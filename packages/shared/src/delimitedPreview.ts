import { GENERIC_MIME_TYPES } from "./image.ts";

export function filePreviewDelimiter(file: { name: string; mimeType?: string }): "," | "\t" | null {
  const mime = file.mimeType?.split(";", 1)[0]?.trim().toLowerCase();
  if (mime === "text/csv") return ",";
  // Windows labels .csv files as Excel sheets when Excel is installed; some
  // browsers and apps label them application/csv.
  if (
    (mime === "application/csv" || mime === "application/vnd.ms-excel") &&
    /\.csv$/i.test(file.name)
  )
    return ",";
  if (mime === "text/tab-separated-values") return "\t";
  if (mime && mime !== "text/plain" && !GENERIC_MIME_TYPES.has(mime)) return null;
  if (/\.csv$/i.test(file.name)) return ",";
  if (/\.tsv$/i.test(file.name)) return "\t";
  return null;
}

export function parseDelimitedPreview(
  text: string,
  delimiter: "," | ";" | "\t",
  {
    maxRows = 100,
    maxColumns = 30,
    maxCellLength = 2000,
    detectCsv = true,
    stripBom = true,
    inputComplete = true,
    onCell,
  }: {
    maxRows?: number;
    maxColumns?: number;
    maxCellLength?: number;
    detectCsv?: boolean;
    stripBom?: boolean;
    inputComplete?: boolean;
    onCell?: (row: number, column: number, start: number, end: number) => void;
  } = {},
) {
  if (delimiter === "," && detectCsv) {
    const detector = createCsvPreviewDetector({ stripBom });
    delimiter = detector.push(text) ?? detector.finish(inputComplete);
  }
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let truncated = false;
  let rowStart = stripBom && text.charCodeAt(0) === 0xfeff ? 1 : 0;
  // At the start of a file, skip blank lines so the first nonempty record is the header.
  // Worker pages pass stripBom: false and can start on an interior blank record.
  while (stripBom && (text[rowStart] === "\r" || text[rowStart] === "\n")) rowStart++;
  let cellStart = rowStart;
  let column = 0;
  const endCell = (end: number) => {
    if (!quoted) onCell?.(rows.length, column, cellStart, end);
    column++;
    if (cell.length > maxCellLength) {
      let end = maxCellLength;
      const before = cell.charCodeAt(end - 1);
      const after = cell.charCodeAt(end);
      if (before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff) end--;
      cell = cell.slice(0, end);
      truncated = true;
    }
    if (row.length < maxColumns) row.push(cell);
    else truncated = true;
    cell = "";
  };
  const boundary = delimiter === "," ? /[",\r\n]/g : delimiter === ";" ? /[";\r\n]/g : /["\t\r\n]/g;
  for (let index = rowStart; index < text.length; index++) {
    const char = text[index];
    if (char === '"') {
      if (quoted && text[index + 1] === '"') {
        if (cell.length <= maxCellLength) cell += '"';
        else truncated = true;
        index++;
        continue;
      }
      if (quoted || cell === "") {
        quoted = !quoted;
        continue;
      }
    }
    if (!quoted && (char === delimiter || char === "\n" || char === "\r")) {
      endCell(index);
      if (char !== delimiter) {
        rows.push(row);
        row = [];
        column = 0;
        if (char === "\r" && text[index + 1] === "\n") index++;
        rowStart = index + 1;
        if (rows.length === maxRows)
          return { rows, truncated: truncated || index < text.length - 1 };
      }
      cellStart = index + 1;
    } else {
      boundary.lastIndex = index + 1;
      const next = boundary.exec(text)?.index ?? text.length;
      // Keep one code unit past the limit so endCell still sees and reports the overflow.
      if (cell.length <= maxCellLength)
        cell += text.slice(index, Math.min(next, index + maxCellLength + 1 - cell.length));
      else truncated = true;
      index = next - 1;
    }
  }
  if (rowStart < text.length) {
    endCell(text.length);
    rows.push(row);
  }
  return { rows, truncated: truncated || quoted };
}

export function deleteDelimitedTrack(
  text: string,
  delimiter: "," | ";" | "\t",
  axis: "row" | "column",
  index: number,
  { detectCsv = true } = {},
) {
  if (!Number.isSafeInteger(index) || index < 0) return null;
  let separator: "," | ";" | "\t" = delimiter;
  if (delimiter === "," && detectCsv) {
    const detector = createCsvPreviewDetector();
    separator = detector.push(text) ?? detector.finish(true);
  }
  const parts: string[] = [];
  let cursor = 0;
  let found = false;
  let rowStart = 0;
  const remove = (start: number, end: number) => {
    parts.push(text.slice(cursor, start));
    cursor = end;
    found = true;
  };
  const parsed = parseDelimitedPreview(text, separator, {
    detectCsv: false,
    maxRows: Infinity,
    maxColumns: Infinity,
    maxCellLength: text.length,
    onCell(row, column, start, end) {
      if (column === 0) rowStart = start;
      if (axis === "column" && column === index) {
        if (column > 0) remove(start - 1, end);
        else remove(start, text[end] === separator ? end + 1 : end);
      }
      if (axis === "row" && row === index && text[end] !== separator) {
        if (end < text.length) remove(rowStart, end + (text.startsWith("\r\n", end) ? 2 : 1));
        else if (row > 0)
          remove(rowStart - (text.slice(rowStart - 2, rowStart) === "\r\n" ? 2 : 1), end);
        else remove(rowStart, end);
      }
    },
  });
  if (parsed.truncated || !found) return null;
  let columns = 0;
  for (const [row, cells] of parsed.rows.entries()) {
    if (axis === "row" && row === index) continue;
    columns = Math.max(columns, cells.length - (axis === "column" && index < cells.length ? 1 : 0));
  }
  const bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
  if (!columns) return { text: bom, columns };
  parts.push(text.slice(cursor));
  let next = parts.join("");
  // A blank final record needs an explicit empty field when the original had no trailing newline.
  if (!/[\r\n]$/.test(text) && (next === bom || /[\r\n]$/.test(next))) next += '""';
  if (separator !== "\t") {
    const detector = createCsvPreviewDetector();
    const detected = detector.push(next) ?? detector.finish(true);
    if (detected !== separator) {
      const protectedFields: string[] = [];
      let from = 0;
      parseDelimitedPreview(next, separator, {
        detectCsv: false,
        maxRows: Infinity,
        maxColumns: Infinity,
        maxCellLength: next.length,
        onCell(_row, _column, start, end) {
          const raw = next.slice(start, end);
          if (raw.startsWith('"') || !raw.includes(detected)) return;
          protectedFields.push(next.slice(from, start), `"${raw.replaceAll('"', '""')}"`);
          from = end;
        },
      });
      next = protectedFields.join("") + next.slice(from);
    }
  }
  return { text: next, columns };
}

export function replaceDelimitedCell(
  text: string,
  delimiter: "," | ";" | "\t",
  row: number,
  column: number,
  value: string,
  { detectCsv = true } = {},
): string | null {
  if (value.includes("\0")) return null;
  let columnDelimiter: "," | ";" | "\t" = delimiter;
  if (delimiter === "," && detectCsv) {
    const detector = createCsvPreviewDetector();
    columnDelimiter = detector.push(text) ?? detector.finish(true);
  }
  let span: { start: number; end: number } | undefined;
  const parsed = parseDelimitedPreview(text, columnDelimiter, {
    maxRows: row + 1,
    maxColumns: column + 1,
    maxCellLength: text.length,
    detectCsv: false,
    onCell: (r, c, start, end) => {
      if (r === row && c === column) span = { start, end };
    },
  });
  if (!span) return null;
  if (parsed.rows[row]?.[column] === value) return text;
  const { start, end } = span;
  const quoted =
    text[start] === '"' ||
    value === "" ||
    value.includes(columnDelimiter) ||
    (columnDelimiter !== "\t" && /[,;]/.test(value)) ||
    /["\r\n]/.test(value);
  const encoded = quoted ? `"${value.replaceAll('"', '""')}"` : value;
  return text.slice(0, start) + encoded + text.slice(end);
}

// Push text until a delimiter is returned, or finish at the end of the sample. Records are
// compared with the header. If both counts stay consistent, a quoted field can break the tie.
export function createCsvPreviewDetector({ stripBom = true } = {}) {
  let headerCommas = 0;
  let headerSemicolons = 0;
  let commas = 0;
  let semicolons = 0;
  let inHeader = true;
  let dataRecords = 0;
  let hasContent = false;
  let quote: "plain" | "quoted" | "closed" = "plain";
  let fieldSeparator: "," | ";" | undefined;
  let quotedDelimiter: "," | ";" | undefined;
  let afterCr = false;
  let first = true;
  let prefix = "";

  function endRecord(): "," | ";" | undefined {
    const content = hasContent;
    const recordCommas = commas;
    const recordSemicolons = semicolons;
    hasContent = false;
    commas = 0;
    semicolons = 0;
    if (!content) return;
    if (inHeader) {
      inHeader = false;
      headerCommas = recordCommas;
      headerSemicolons = recordSemicolons;
      return headerSemicolons === 0 ? "," : undefined;
    }
    dataRecords++;
    if (recordSemicolons !== headerSemicolons) return ",";
    if (headerCommas === 0 || recordCommas !== headerCommas) return ";";
  }

  return {
    push(text: string): "," | ";" | undefined {
      if (text.length === 0) return;
      const start = first && stripBom && text.charCodeAt(0) === 0xfeff ? 1 : 0;
      first = false;
      // Calc may quote the entire sep=; line. Wait for its line break across chunks
      // so an ordinary first field like "sep=;",price doesn't override detection.
      const remaining = '"sep=;"\n'.length - prefix.length;
      if (remaining > 0) {
        prefix += text.slice(start, start + remaining);
        if (/^(?:sep=;|"sep=;")[\r\n]/.test(prefix)) return ";";
      }
      for (let index = start; index < text.length; index++) {
        const char = text[index];
        if (afterCr) {
          afterCr = false;
          if (char === "\n") continue;
        }
        if (quote === "quoted") {
          hasContent = true;
          if (char === '"') quote = "closed";
          continue;
        }
        if (quote === "closed") {
          if (char === '"') {
            quote = "quoted";
            continue;
          }
          quote = "plain";
          // A record's first field is quoted under either delimiter, so what follows its close decides.
          if (!fieldSeparator && (char === "," || char === ";")) return char;
          if (char === fieldSeparator || char === "\r" || char === "\n") {
            quotedDelimiter ??= fieldSeparator;
          }
        }
        if (char === "\n" || char === "\r") {
          const delimiter = endRecord();
          if (delimiter !== undefined) return delimiter;
          afterCr = char === "\r";
          fieldSeparator = undefined;
          continue;
        }
        const recordStart = !hasContent;
        hasContent = true;
        if (char === '"' && (recordStart || fieldSeparator)) {
          quote = "quoted";
          continue;
        }
        if (char === ",") commas++;
        else if (char === ";") semicolons++;
        fieldSeparator = char === "," || char === ";" ? char : undefined;
      }
    },
    finish(inputComplete: boolean): "," | ";" {
      if (inputComplete && (inHeader || hasContent) && quote !== "quoted") {
        if (quote === "closed") quotedDelimiter ??= fieldSeparator;
        const delimiter = endRecord();
        if (delimiter !== undefined) return delimiter;
      }
      if (dataRecords > 0) return quotedDelimiter ?? ",";
      if (inHeader) return ",";
      if (inputComplete) return quotedDelimiter ?? (headerSemicolons > headerCommas ? ";" : ",");
      // Trust a comma-free header unless the partial record already rules it out.
      return headerCommas === 0 && semicolons <= headerSemicolons ? ";" : ",";
    },
  };
}
