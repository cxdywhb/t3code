import { filePreviewResponseSize } from "@t3tools/client-runtime/file-preview";
import { createCsvPreviewDetector, parseDelimitedPreview } from "@t3tools/shared/delimitedPreview";
import {
  createLegacyTextEncodingDetector,
  type LegacyTextEncoding,
} from "@t3tools/shared/filePreview";
import {
  LARGE_TEXT_MAX_BYTES,
  LARGE_TEXT_MAX_ROWS,
  LARGE_TEXT_MAX_COLUMNS,
  PREVIEW_PAGE_ROWS,
  type TextPreviewRequest,
  type TextPreviewResult,
} from "./largeTextProtocol";
import { PreviewError, previewFailure } from "./previewFailure";

import { originalRow, collectHit, type SearchPage } from "./previewSearchResults";

const chunks: { start: number; blob: Blob }[] = [];
const offsets: Float64Array[] = [new Float64Array(65536)];
let entries = 1;
let size = 0;
let delimiter: "," | ";" | "\t" | null = null;
let complete = false;
let columns = 1;
// Row and field boundary bytes (\n, \r, \t, ",", ";", '"') never occur inside a GB18030 or
// CP949 character (trail bytes are 0x30-0x39 or 0x40-0xFE), so each page decodes alone.
let encoding: "utf-8" | LegacyTextEncoding = "utf-8";
// Sent or asked for so far; they are sent again when more bytes change the encoding.
const wantedPages = new Map<number, { hidden: number[]; view: number }>();
const MAX_RECORD_BYTES = 1024 * 1024;
function reply(value: TextPreviewResult) {
  self.postMessage(value, { transfer: [] });
}
function meta(columnWidthsEm?: number[]) {
  reply({
    type: "meta",
    count: entries - 1,
    columns: Math.min(LARGE_TEXT_MAX_COLUMNS, columns),
    columnsTruncated: columns > LARGE_TEXT_MAX_COLUMNS,
    delimiter,
    complete,
    sizeBytes: size,
    ...(columnWidthsEm ? { columnWidthsEm } : {}),
  });
}
function at(index: number) {
  return offsets[index >>> 16]![index & 65535]!;
}
function set(index: number, value: number) {
  offsets[index >>> 16] ??= new Float64Array(65536);
  offsets[index >>> 16]![index & 65535] = value;
}
async function read(start: number, end: number, as = encoding) {
  let low = 0;
  let high = chunks.length;
  while (low + 1 < high) {
    const mid = (low + high) >>> 1;
    if (chunks[mid]!.start <= start) low = mid;
    else high = mid;
  }
  const parts: Blob[] = [];
  for (let i = low; i < chunks.length; i++) {
    const part = chunks[i]!;
    if (part.start >= end) break;
    parts.push(part.blob.slice(Math.max(0, start - part.start), end - part.start));
  }
  const bytes = await new Blob(parts).arrayBuffer();
  try {
    return new TextDecoder(as, { fatal: true, ignoreBOM: start > 0 }).decode(bytes);
  } catch {
    throw new PreviewError({ code: "text-not-utf8" });
  }
}
async function readRows(start: number, end: number, maxCellLength = 1024 * 1024) {
  const text = await read(at(start), at(end));
  return delimiter
    ? parseDelimitedPreview(text, delimiter, {
        maxRows: end - start,
        maxColumns: LARGE_TEXT_MAX_COLUMNS,
        maxCellLength,
        detectCsv: false,
        stripBom: false,
      }).rows
    : text
        .replace(/\r?\n$|\r$/, "")
        .split(/\r\n|\n|\r/)
        .map((line) => [line]);
}

async function page(index: number, hidden: number[] = [], view = 0) {
  const start = index * PREVIEW_PAGE_ROWS;
  const end = Math.min(entries - 1 - hidden.length, start + PREVIEW_PAGE_ROWS);
  if (start >= end) return;
  const as = encoding;
  if ((wantedPages.get(index)?.view ?? 0) <= view) wantedPages.set(index, { hidden, view });
  if (!hidden.length) {
    const rows = await readRows(start, end);
    if (as !== encoding) return page(index, hidden, view);
    reply({ type: "page", index, rows, ...(view && { view }) });
    return;
  }
  const rows: string[][] = [];
  let first = originalRow(start, hidden);
  const last = originalRow(end - 1, hidden);
  for (const skip of hidden) {
    if (skip < first) continue;
    if (skip > last) break;
    if (skip > first) rows.push(...(await readRows(first, skip)));
    first = skip + 1;
  }
  rows.push(...(await readRows(first, last + 1)));
  if (as !== encoding) return page(index, hidden, view);
  reply({ type: "page", index, rows, view });
}

let searching: number | null = null;
async function search(input: Extract<TextPreviewRequest, { type: "search" }>) {
  searching = input.id;
  const result: SearchPage = { total: 0, hits: [] };
  const needle = input.query.toLowerCase();
  const hiddenRows = new Set(input.hiddenRows);
  const hiddenColumns = new Set(input.hiddenColumns);
  for (let start = 0; start < entries - 1;) {
    let end = Math.min(entries - 1, start + 1024);
    while (end > start + 1 && at(end) - at(start) > 1024 * 1024)
      end = start + Math.ceil((end - start) / 2);
    const rows = await readRows(start, end);
    if (searching !== input.id) return;
    for (const [local, cells] of rows.entries()) {
      const row = start + local;
      if (hiddenRows.has(row)) continue;
      const edits = input.edits?.get(row);
      for (const [column, original] of cells.entries()) {
        if (hiddenColumns.has(column)) continue;
        const value = edits?.get(column) ?? original;
        const at = value.toLowerCase().indexOf(needle);
        if (at >= 0)
          collectHit(result, input.offset, row, delimiter ? column : undefined, value, at);
      }
    }
    start = end;
  }
  reply({ type: "search", id: input.id, result });
}

// Estimate the widest physical line in ems. Widths beyond the display cap need no more scanning.
function naturalWidthEm(value: string) {
  let line = 0;
  let widest = 0;
  for (const char of value) {
    if (char === "\n" || char === "\r") line = 0;
    else if (char === "\t") line += 4;
    else line += char.charCodeAt(0) < 256 ? 0.6 : 1;
    widest = Math.max(widest, line);
    if (widest >= 64) break;
  }
  return widest;
}

async function sampleColumnWidths() {
  const count = entries - 1;
  const samples: number[][] = Array.from(
    { length: Math.min(columns, LARGE_TEXT_MAX_COLUMNS) },
    () => [],
  );
  const header: number[] = [];
  const block = PREVIEW_PAGE_ROWS;
  const starts =
    count <= 3 * block
      ? [0, block, 2 * block].filter((start) => start < count)
      : [0, Math.floor((count - block) / 2), count - block];
  for (const start of starts) {
    // Only a bounded prefix is needed for width estimation; page reads retain the full field.
    const rows = await readRows(start, Math.min(start + block, count), 2048);
    for (const [offset, row] of rows.entries()) {
      for (const [column, value] of row.entries()) {
        if (!value) continue;
        const width = naturalWidthEm(value);
        if (start + offset === 0) header[column] = width;
        else samples[column]?.push(width);
      }
    }
  }
  return samples.map((widths, column) => {
    widths.sort((a, b) => a - b);
    return Math.max(header[column] ?? 0, widths[Math.ceil(widths.length * 0.9) - 1] ?? 0);
  });
}
async function open(input: Extract<TextPreviewRequest, { type: "open" }>) {
  delimiter = input.delimiter;
  const limit = input.allowLargeFile ? Infinity : LARGE_TEXT_MAX_BYTES;
  if (input.sizeBytes !== undefined && input.sizeBytes > limit)
    throw new PreviewError({ code: "document-too-large", sizeBytes: input.sizeBytes });
  let response =
    input.sizeBytes === 0
      ? new Response(new Blob([]))
      : input.text !== undefined
        ? new Response(new Blob([input.text]))
        : await fetch(input.src!, {
            headers: input.allowLargeFile ? {} : { Range: `bytes=0-${limit}` },
            cache: "no-store",
          });
  if (!response.ok) void response.body?.cancel().catch(() => undefined);
  if (response.status === 416 && response.headers.get("content-range") === "bytes */0") {
    response = new Response(new Blob([]));
  }
  if (response.status === 413) throw new PreviewError({ code: "document-too-large" });
  if (!response.ok || !response.body) throw new PreviewError({ code: "document-unavailable" });
  const total = filePreviewResponseSize(response);
  if (total !== undefined && total > limit) {
    void response.body.cancel().catch(() => undefined);
    throw new PreviewError({ code: "document-too-large", sizeBytes: total });
  }
  const reader = response.body.getReader();
  let state = 0;
  let fieldStart = true;
  let cr = false;
  let rowColumns = 1;
  let first = false;
  const utf8 = new TextDecoder("utf-8", { fatal: true });
  let legacy: ReturnType<typeof createLegacyTextEncodingDetector> | undefined;
  const checkEncoding = async (value?: Uint8Array) => {
    if (legacy) {
      if (value) legacy.push(value);
    } else {
      try {
        utf8.decode(value, { stream: value !== undefined });
        return;
      } catch {
        legacy = createLegacyTextEncodingDetector();
        for (const chunk of chunks) legacy.push(new Uint8Array(await chunk.blob.arrayBuffer()));
      }
    }
    const next = legacy.encoding();
    if (next === encoding) return;
    encoding = next;
    for (const [index, { hidden, view }] of wantedPages) await page(index, hidden, view);
  };
  let bom = 0;
  try {
    let prefix: Uint8Array<ArrayBuffer> | undefined;
    if (delimiter === ",") {
      const parts: Uint8Array<ArrayBuffer>[] = [];
      const detector = createCsvPreviewDetector({ stripBom: false });
      const decoder = new TextDecoder();
      let length = 0;
      let detected: "," | ";" | undefined;
      while (length <= 1024 * 1024 && detected === undefined) {
        const next = await reader.read();
        if (next.done) {
          detected = detector.push(decoder.decode()) ?? detector.finish(!input.truncated);
          break;
        }
        parts.push(next.value);
        length += next.value.length;
        detected = detector.push(decoder.decode(next.value, { stream: true }));
      }
      prefix = new Uint8Array(await new Blob(parts).arrayBuffer());
      delimiter = detected ?? detector.finish(false);
    }
    const separator = delimiter?.charCodeAt(0);
    while (true) {
      const next = prefix ? { value: prefix, done: false as const } : await reader.read();
      prefix = undefined;
      if (next.done) break;
      const value = next.value;
      if (size + value.length > limit) throw new PreviewError({ code: "document-too-large" });
      chunks.push({ start: size, blob: new Blob([value]) });
      await checkEncoding(value);
      for (let i = 0; i < value.length; i++) {
        // Past the BOM, check the record limit once per run of ordinary bytes.
        if (!cr && state === 0 && size + i >= 3 && value[i]! > 13) {
          const lastAllowed = at(entries - 1) + MAX_RECORD_BYTES - size;
          if (separator === undefined) {
            while (i < value.length && value[i]! > 13) i++;
          } else {
            const start = i;
            while (i < value.length && value[i]! > 13 && value[i] !== separator && value[i] !== 34)
              i++;
            if (i > start) fieldStart = false;
          }
          if (i - 1 > lastAllowed) throw new PreviewError({ code: "text-line-too-long" });
          if (i === value.length) break;
        }
        const byte = value[i]!;
        const pos = size + i;
        if (pos === bom && byte === [239, 187, 191][pos]) {
          bom++;
          continue;
        }
        // EF or EF BB without the rest of the UTF-8 BOM is the start of the first field's text.
        if (bom > 0 && bom < 3) {
          bom = 3;
          fieldStart = false;
        }
        if (byte === 0) throw new PreviewError({ code: "text-binary" });
        if (pos - at(entries - 1) > MAX_RECORD_BYTES)
          throw new PreviewError({ code: "text-line-too-long" });
        if (cr) {
          cr = false;
          if (byte === 10) {
            set(entries - 1, pos + 1);
            continue;
          }
        }
        if (delimiter) {
          if (state === 1) {
            if (byte === 34) state = 2;
            continue;
          }
          if (state === 2) {
            if (byte === 34) {
              state = 1;
              continue;
            }
            state = 0;
          }
          if (byte === 34 && fieldStart) {
            state = 1;
            fieldStart = false;
            continue;
          }
          if (byte === separator) {
            rowColumns++;
            fieldStart = true;
            continue;
          }
        }
        if (byte === 10 || byte === 13) {
          if (delimiter && entries === 1 && fieldStart && rowColumns === 1) {
            // Move the table's start offset while retaining the original bytes for Copy.
            set(0, pos + 1);
          } else {
            if (entries > LARGE_TEXT_MAX_ROWS)
              throw new PreviewError({ code: "text-too-many-rows" });
            set(entries++, pos + 1);
            columns = Math.max(columns, rowColumns);
          }
          rowColumns = 1;
          fieldStart = true;
          cr = byte === 13;
        } else fieldStart = false;
      }
      size += value.length;
      if (!first && entries > 1) {
        meta();
        await page(0);
        first = true;
      }
    }
    await checkEncoding();
    if (total !== undefined && size !== total)
      throw new PreviewError({ code: "text-download-incomplete" });
    if (size > at(entries - 1) && !(size === 3 && entries === 1 && (await read(0, size)) === "")) {
      if (size - at(entries - 1) > MAX_RECORD_BYTES)
        throw new PreviewError({ code: "text-line-too-long" });
      if (entries > LARGE_TEXT_MAX_ROWS) throw new PreviewError({ code: "text-too-many-rows" });
      set(entries++, size);
      columns = Math.max(columns, rowColumns);
    }
    const widths = delimiter && entries > 1 ? await sampleColumnWidths() : undefined;
    complete = true;
    meta(widths);
    await page(0);
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}
self.addEventListener("message", (event: MessageEvent<TextPreviewRequest>) => {
  const input = event.data;
  if (input.type === "cancelSearch") {
    if (searching === input.id) searching = null;
    return;
  }
  if (input.type === "search") {
    void search(input).catch(() => reply({ type: "search", id: input.id, result: null }));
    return;
  }
  void (
    input.type === "open"
      ? open(input)
      : input.type === "page"
        ? page(input.index, input.hidden, input.view)
        : complete
          ? read(0, size).then((text) => reply({ type: "copy", text }))
          : Promise.reject(new PreviewError({ code: "text-copy-before-loaded" }))
  ).catch((cause: unknown) =>
    reply({
      type: "error",
      operation: input.type,
      ...previewFailure(cause, "read-failed"),
    }),
  );
});
