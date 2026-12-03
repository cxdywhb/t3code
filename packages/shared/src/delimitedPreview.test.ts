import { describe, expect, it } from "vite-plus/test";
import {
  createCsvPreviewDetector,
  deleteDelimitedTrack,
  filePreviewDelimiter,
  parseDelimitedPreview,
  replaceDelimitedCell,
} from "./delimitedPreview.ts";

describe("delimited cell editing", () => {
  it("replaces only the requested cell while retaining original line endings and other fields", () => {
    const text = '\ufeffname,comment,number\r\n"Ada","old\r\nline",0004\r\nBob,,0020';
    expect(replaceDelimitedCell(text, ",", 1, 1, 'new, "quoted"\nline')).toBe(
      '\ufeffname,comment,number\r\n"Ada","new, ""quoted""\nline",0004\r\nBob,,0020',
    );
    expect(replaceDelimitedCell(text, ",", 1, 1, "old\r\nline")).toBe(text);
  });

  it("honors the detected delimiter and preserves a record emptied by an edit", () => {
    expect(replaceDelimitedCell("a;b\r\n1;2", ",", 0, 1, "b;c")).toBe('a;"b;c"\r\n1;2');
    expect(replaceDelimitedCell("one\ttwo\r\n3\t4", "\t", 1, 0, "5\t6")).toBe(
      'one\ttwo\r\n"5\t6"\t4',
    );
    expect(replaceDelimitedCell("last", ",", 0, 0, "")).toBe('""');
    expect(replaceDelimitedCell('one,"unfinished', ",", 0, 1, "new")).toBeNull();
    expect(replaceDelimitedCell("one", ",", 0, 1, "new")).toBeNull();
  });
});

describe("delimited file previews", () => {
  it("falls back to the file name under generic MIME types", () => {
    expect(filePreviewDelimiter({ name: "a.csv", mimeType: "binary/octet-stream" })).toBe(",");
    expect(filePreviewDelimiter({ name: "a.tsv", mimeType: "application/unknown" })).toBe("\t");
  });
  it("preserves quoted separators, escaped quotes, blank cells and line breaks", () => {
    expect(
      parseDelimitedPreview('\ufeffname,notes,empty\r\n"A, B","say ""hi""\nagain",\r\n', ","),
    ).toEqual({
      rows: [
        ["name", "notes", "empty"],
        ["A, B", 'say "hi"\nagain', ""],
      ],
      truncated: false,
    });
    expect(parseDelimitedPreview("one\ttwo\n\tthree", "\t").rows).toEqual([
      ["one", "two"],
      ["", "three"],
    ]);
  });
  it("detects semicolon-separated CSV from its first records outside quotes", () => {
    expect(parseDelimitedPreview("Mass, kg;Count\n5;2", ",").rows).toEqual([
      ["Mass, kg", "Count"],
      ["5", "2"],
    ]);
    expect(parseDelimitedPreview("a;b\r\n1;2,5", ",").rows).toEqual([
      ["a", "b"],
      ["1", "2,5"],
    ]);
    expect(parseDelimitedPreview('name,notes\nAlice,"a;b;c"', ",").rows).toEqual([
      ["name", "notes"],
      ["Alice", "a;b;c"],
    ]);
    expect(parseDelimitedPreview('"a, b";notes\nAlice;"say ""hi""\nagain"', ",").rows).toEqual([
      ["a, b", "notes"],
      ["Alice", 'say "hi"\nagain'],
    ]);
    expect(parseDelimitedPreview("a,b;c", ",").rows).toEqual([["a", "b;c"]]);
    expect(parseDelimitedPreview("id,notes;more;extra\n1,plain\n2,ordinary", ",").rows).toEqual([
      ["id", "notes;more;extra"],
      ["1", "plain"],
      ["2", "ordinary"],
    ]);
    expect(
      parseDelimitedPreview("id,notes;more;extra\n1,plain;other;last\n2,ordinary;next;end", ",")
        .rows,
    ).toEqual([
      ["id", "notes;more;extra"],
      ["1", "plain;other;last"],
      ["2", "ordinary;next;end"],
    ]);
    expect(parseDelimitedPreview('12",name\n24",a;b;c', ",").rows).toEqual([
      ['12"', "name"],
      ['24"', "a;b;c"],
    ]);
    expect(parseDelimitedPreview("a;b\tvalue", "\t").rows).toEqual([["a;b", "value"]]);
    expect(parseDelimitedPreview("\ufeff\r\n\r\nItem;Price\r\nBolt;3,5\r\n", ",").rows).toEqual([
      ["Item", "Price"],
      ["Bolt", "3,5"],
    ]);
    expect(parseDelimitedPreview("\n\nA\tB\n\n1\t2\n", "\t").rows).toEqual([
      ["A", "B"],
      [""],
      ["1", "2"],
    ]);
  });
  it.each([
    ["inside the header", "Name;Role", ["Name;Role"]],
    [
      "inside the second record with a semicolon header",
      "Name;Role;Team\nDoe",
      ["Name", "Role", "Team"],
    ],
    ["inside the second record with a mixed header", "a;b;c,name\n1", ["a;b;c", "name"]],
    ["after the second record exceeds the header", "Name;Role;Team\nDoe;a;b;c", ["Name;Role;Team"]],
  ])("detects the delimiter when a CSV prefix ends %s", (_label, text, header) => {
    expect(parseDelimitedPreview(text, ",", { inputComplete: false }).rows[0]).toEqual(header);
  });
  it("keeps reading CSV records until one tells commas and semicolons apart", () => {
    expect(
      parseDelimitedPreview(
        "Name, full;Role\nDoe, Jane;Engineer\nRoe, Rick;Designer\nPrince;Artist\n",
        ",",
      ).rows,
    ).toEqual([
      ["Name, full", "Role"],
      ["Doe, Jane", "Engineer"],
      ["Roe, Rick", "Designer"],
      ["Prince", "Artist"],
    ]);
    expect(parseDelimitedPreview("a,b;c\n1,2;3\n4,5;6\n7,8", ",").rows.at(-1)).toEqual(["7", "8"]);
    expect(
      parseDelimitedPreview("Name, full;Role\nDoe, Jane;Engineer\nPrince;Artist", ",", {
        inputComplete: false,
      }).rows[0],
    ).toEqual(["Name", " full;Role"]);
  });
  it("detects the delimiter immediately after a record-start closing quote", () => {
    const sample = 'head;other,notes\r\n"first;value\r\nwith ""quotes""";last,more\r\n';
    expect(parseDelimitedPreview(sample, ",")).toEqual({
      rows: [
        ["head", "other,notes"],
        ['first;value\r\nwith "quotes"', "last,more"],
      ],
      truncated: false,
    });

    const splitAt = sample.indexOf(";last");
    const detector = createCsvPreviewDetector();
    expect(detector.push(sample.slice(0, splitAt))).toBeUndefined();
    expect(detector.push(sample.slice(splitAt))).toBe(";");

    const doubledQuoteSplit = createCsvPreviewDetector();
    const quoteSplitAt = sample.indexOf('""quotes') + 1;
    expect(doubledQuoteSplit.push(sample.slice(0, quoteSplitAt))).toBeUndefined();
    expect(doubledQuoteSplit.push(sample.slice(quoteSplitAt))).toBe(";");

    expect(parseDelimitedPreview('head,other;notes\nfoo;"bar";baz,qux\n', ",").rows).toEqual([
      ["head", "other;notes"],
      ['foo;"bar";baz', "qux"],
    ]);
  });
  describe.each([",", "\t"] as const)("with delimiter %j", (delimiter) => {
    it("preserves a final quoted empty record without requiring a line ending", () => {
      for (const ending of ["", "\n", "\r\n"]) {
        expect(parseDelimitedPreview(`name\r\nAlice\r\n""${ending}`, delimiter)).toEqual({
          rows: [["name"], ["Alice"], [""]],
          truncated: false,
        });
      }
      expect(parseDelimitedPreview('""', delimiter)).toEqual({
        rows: [[""]],
        truncated: false,
      });
    });
    it("does not invent records for empty input or a trailing line ending", () => {
      for (const prefix of ["", "\ufeff"]) {
        expect(parseDelimitedPreview(prefix, delimiter).rows).toEqual([]);
        expect(parseDelimitedPreview(`${prefix}name\r\n`, delimiter).rows).toEqual([["name"]]);
        expect(parseDelimitedPreview(`${prefix}""`, delimiter).rows).toEqual([[""]]);
      }
    });
    it("keeps a quoted empty record at the row limit", () => {
      const text = `${"name\n".repeat(99)}""`;
      const preview = parseDelimitedPreview(text, delimiter);
      expect(preview.rows).toHaveLength(100);
      expect(preview.rows.at(-1)).toEqual([""]);
      expect(preview.truncated).toBe(false);
      expect(parseDelimitedPreview(`${text}\nextra`, delimiter).truncated).toBe(true);
    });
  });
  it("bounds rows, columns and cell length and reports partial content", () => {
    const table = parseDelimitedPreview(
      Array.from({ length: 101 }, () =>
        Array.from({ length: 31 }, () => "x".repeat(2001)).join(","),
      ).join("\n"),
      ",",
    );
    expect(table.truncated).toBe(true);
    expect(table.rows).toHaveLength(100);
    expect(table.rows[0]).toHaveLength(30);
    expect(table.rows[0]?.[0]).toHaveLength(2000);
    expect(parseDelimitedPreview('a,"unfinished', ",").truncated).toBe(true);
  });
  describe.each([",", "\t"] as const)("Unicode cells with delimiter %j", (delimiter) => {
    it.each([false, true])("does not split surrogate pairs in quoted=%s cells", (quoted) => {
      const prefix = "x".repeat(1999);
      const value = `${prefix}😀tail`;
      const input = `${quoted ? `"${value}"` : value}${delimiter}next\nlast`;
      expect(parseDelimitedPreview(input, delimiter)).toEqual({
        rows: [[prefix, "next"], ["last"]],
        truncated: true,
      });
    });
    it("keeps pairs that fit and truncates later characters", () => {
      const value = `${"x".repeat(1998)}😀`;
      expect(parseDelimitedPreview(value, delimiter)).toEqual({
        rows: [[value]],
        truncated: false,
      });
      expect(parseDelimitedPreview(`${value}tail`, delimiter)).toEqual({
        rows: [[value]],
        truncated: true,
      });
    });
    it("keeps escaped quotes and BMP text at the same limit", () => {
      const prefix = "x".repeat(1999);
      expect(parseDelimitedPreview(`"${prefix}""tail"`, delimiter)).toEqual({
        rows: [[`${prefix}"`]],
        truncated: true,
      });
      expect(parseDelimitedPreview(`${prefix}éextra`, delimiter)).toEqual({
        rows: [[`${prefix}é`]],
        truncated: true,
      });
    });
  });
  it("reads worker pages beyond the old row, column and cell limits", () => {
    const text = Array.from({ length: 128 }, (_, row) =>
      Array.from({ length: 40 }, (_, column) => `${row}:${column}`).join(","),
    ).join("\n");
    const result = parseDelimitedPreview(text, ",", {
      maxRows: 128,
      maxColumns: 40,
      maxCellLength: 4096,
    });
    expect(result.rows).toHaveLength(128);
    expect(result.rows.at(-1)?.at(-1)).toBe("127:39");
    expect(result.truncated).toBe(false);
    expect(
      parseDelimitedPreview(`"${"x".repeat(3000)}"`, ",", {
        maxRows: 1,
        maxColumns: 1,
        maxCellLength: 4096,
      }).rows[0]?.[0],
    ).toHaveLength(3000);
  });
});

it("deletes logical records and fields without reserializing other values", () => {
  const csv = '\uFEFFa;b;c\r\n01;"two\r\nlines";"005"\r\nlast;;';
  expect(deleteDelimitedTrack(csv, ",", "row", 1)?.text).toBe("\uFEFFa;b;c\r\nlast;;");
  expect(deleteDelimitedTrack(csv, ",", "column", 1)?.text).toBe('\uFEFFa;c\r\n01;"005"\r\nlast;');
  expect(deleteDelimitedTrack(csv, ",", "row", 2)?.text).toBe(
    '\uFEFFa;b;c\r\n01;"two\r\nlines";"005"',
  );
  expect(deleteDelimitedTrack("a\tb\n1\n2\t3\n", "\t", "column", 1)?.text).toBe("a\n1\n2\n");
  expect(deleteDelimitedTrack("a,b\nsolo", ",", "column", 0)?.text).toBe('b\n""');
  expect(deleteDelimitedTrack("\ufeffid\r\n1", ",", "column", 0)?.text).toBe("\ufeff");
  expect(deleteDelimitedTrack("a,b\nx,", ",", "column", 0)?.text).toBe('b\n""');
  expect(deleteDelimitedTrack("h\n\nx", ",", "row", 2)?.text).toBe('h\n""');
  expect(deleteDelimitedTrack("a,b\n1,2,3", ",", "row", 1)).toEqual({ text: "a,b", columns: 2 });
  expect(deleteDelimitedTrack('a,b\n1,"open', ",", "row", 0)).toBeNull();
});

it("preserves the indexed delimiter across edits and row deletions", () => {
  expect(replaceDelimitedCell("A,B\nC;D,E,F", ",", 0, 0, "A;X", { detectCsv: false })).toBe(
    '"A;X",B\nC;D,E,F',
  );
  const singleColumn = deleteDelimitedTrack("name;id,value\nsam;2,10\npat;3,20", ",", "column", 1);
  expect(singleColumn?.text).toBe('"name;id"\n"sam;2"\n"pat;3"');
  expect(parseDelimitedPreview(singleColumn!.text, ",").rows).toEqual([
    ["name;id"],
    ["sam;2"],
    ["pat;3"],
  ]);
  const deleted = deleteDelimitedTrack(
    "Left;tag,Right\nkeep,only\npayload;tag,with,extra",
    ",",
    "row",
    1,
    { detectCsv: false },
  );
  expect(deleted).toEqual({ text: '"Left;tag",Right\n"payload;tag",with,extra', columns: 3 });
  expect(replaceDelimitedCell(deleted!.text, ",", 1, 1, "Z", { detectCsv: false })).toBe(
    '"Left;tag",Right\n"payload;tag",Z,extra',
  );
});
