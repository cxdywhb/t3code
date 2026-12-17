import { createElement } from "react";
import { expect, it, vi } from "vite-plus/test";
import JSZip from "jszip";
import "~/index.css";
import { act, render } from "../../../../test/render";
import Spreadsheet from "./Spreadsheet";
import { type SheetMethods } from "./sheet-protocol";

import { createWorkerClient } from "./worker-rpc";

import { page, userEvent } from "vite-plus/test/browser";

async function renderSparseSheet(onError = vi.fn()) {
  const archive = new JSZip();
  archive.file(
    "xl/workbook.xml",
    '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sample" sheetId="1" r:id="sheet"/></sheets></workbook>',
  );
  archive.file(
    "xl/_rels/workbook.xml.rels",
    '<Relationships><Relationship Id="sheet" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
  );
  archive.file(
    "xl/worksheets/sheet1.xml",
    '<worksheet><sheetData><row r="1"><c r="A1"><v>42</v></c></row><row r="1000"><c r="A1000"><v>4299</v></c></row></sheetData></worksheet>',
  );
  const bytes = await archive.generateAsync({ type: "arraybuffer" });
  const container = document.createElement("div");
  Object.assign(container.style, { display: "flex", width: "500px", height: "300px" });
  return render(
    createElement(Spreadsheet, {
      bytes,
      view: { digitWidth: 7, themeFonts: { major: "Calibri Light", minor: "Calibri" } },
      onDetails: vi.fn(),
      onError,
    }),
    { container },
  );
}

it("follows the search field's arrow keys to distant worksheet cells", async () => {
  await using screen = await renderSparseSheet();
  const grid = screen.getByRole("grid", { name: "Sample" });
  await expect.element(grid).toBeVisible();
  await screen.getByRole("button", { name: "Find in preview" }).click();
  const input = page.getByRole("combobox", { name: "Find in preview" });
  await input.fill("42");
  await expect.element(page.getByRole("option", { name: /Row 1000/ })).toBeVisible();
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(grid).toHaveAttribute("aria-activedescendant", "office-cell-999-0");
  await vi.waitFor(() => expect(grid.element().scrollTop).toBeGreaterThan(1000));
  await expect.element(input).toHaveFocus();
  await userEvent.keyboard("{ArrowUp}");
  await expect.element(grid).toHaveAttribute("aria-activedescendant", "office-cell-0-0");
  await vi.waitFor(() => expect(grid.element().scrollTop).toBe(0));
  await expect.element(input).toHaveFocus();
});

it("requests current dimensions after resizing and scrolling away and back before a frame arrives", async () => {
  const onError = vi.fn();
  await using screen = await renderSparseSheet(onError);
  await expect.element(screen.getByRole("grid", { name: "Sample" })).toBeVisible();
  const root = screen.getByRole("grid", { name: "Sample" }).element();
  const canvas = root.querySelector("canvas")!;
  await vi.waitFor(() => {
    expect(canvas.getContext("2d")!.getImageData(10, 10, 1, 1).data[0]).toBeGreaterThan(0);
    expect(canvas.getContext("2d")!.getImageData(10, 10, 1, 1).data[0]).toBeLessThan(255);
  });
  const postMessage = Worker.prototype.postMessage;
  const pending: { worker: Worker; message: unknown; options: unknown }[] = [];
  using _frames = vi.spyOn(Worker.prototype, "postMessage").mockImplementation(function (
    this: Worker,
    message: unknown,
    options?: Transferable[] | StructuredSerializeOptions,
  ) {
    if (
      typeof message === "object" &&
      message !== null &&
      "method" in message &&
      message.method === "frame"
    ) {
      pending.push({ worker: this, message, options });
      return;
    }
    Reflect.apply(postMessage, this, [message, options]);
  });
  // Synthetic pointer events have no browser pointer to capture.
  using _capture = vi.spyOn(root, "setPointerCapture").mockImplementation(() => {});
  using _release = vi.spyOn(root, "releasePointerCapture").mockImplementation(() => {});
  const rect = canvas.getBoundingClientRect();
  const pointer = { bubbles: true, pointerId: 1, button: 0, clientY: rect.top + 10 };
  await act(() => {
    root.dispatchEvent(new PointerEvent("pointerdown", { ...pointer, clientX: rect.left + 108 }));
    root.dispatchEvent(new PointerEvent("pointermove", { ...pointer, clientX: rect.left + 148 }));
    root.dispatchEvent(new PointerEvent("pointerup", { ...pointer, clientX: rect.left + 148 }));
  });
  await vi.waitFor(() => expect(pending).toHaveLength(1));
  await act(() => root.scrollTo({ top: 2000 }));
  await vi.waitFor(() => expect(pending).toHaveLength(2));
  await act(() => root.scrollTo({ top: 0 }));
  await vi.waitFor(() => expect(pending).toHaveLength(3));
  expect(pending[2]!.message).toMatchObject({ input: { x: 0, y: 0 } });
  const frame = pending[2]!;
  if (typeof frame.message !== "object" || frame.message === null || !("id" in frame.message))
    throw new Error("Missing frame request id");
  frame.worker.dispatchEvent(
    new MessageEvent("message", {
      data: { id: frame.message.id, ok: false, superseded: false, message: "Frame failed" },
    }),
  );
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent("These cells could not be drawn.");
  await act(() => root.dispatchEvent(new Event("scroll")));
  await vi.waitFor(() => expect(pending).toHaveLength(4));
  const retry = pending[3]!;
  expect(retry.message).toMatchObject({ input: { x: 0, y: 0 } });
  Reflect.apply(postMessage, retry.worker, [retry.message, retry.options]);
  await expect.element(screen.getByRole("status")).not.toBeInTheDocument();
  const ratio = window.devicePixelRatio || 1;
  await vi.waitFor(() => {
    expect([
      ...canvas.getContext("2d")!.getImageData(Math.round(140 * ratio), Math.round(5 * ratio), 1, 1)
        .data,
    ]).toEqual([211, 236, 221, 255]);
  });
  expect(onError).not.toHaveBeenCalled();
});

it("only a plain click or Enter inside the cells follows a hyperlink", async () => {
  const archive = new JSZip();
  archive.file(
    "xl/workbook.xml",
    '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Summary" sheetId="1" r:id="rId1"/></sheets></workbook>',
  );
  archive.file(
    "xl/_rels/workbook.xml.rels",
    '<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
  );
  // A1 holds no text: a frame with text waits on fetching its font, which can outlast `vi.waitFor`.
  archive.file(
    "xl/worksheets/sheet1.xml",
    '<worksheet xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetData><row r="1"><c r="A1"/></row></sheetData><hyperlinks><hyperlink ref="A1:Z60" r:id="rId1"/></hyperlinks></worksheet>',
  );
  archive.file(
    "xl/worksheets/_rels/sheet1.xml.rels",
    '<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com" TargetMode="External"/></Relationships>',
  );
  const bytes = await archive.generateAsync({ type: "arraybuffer" });
  const container = document.createElement("div");
  Object.assign(container.style, { display: "flex", width: "500px", height: "300px" });
  await using screen = await render(
    createElement(Spreadsheet, {
      bytes,
      view: { digitWidth: 7, themeFonts: { major: "Calibri Light", minor: "Calibri" } },
      onDetails: vi.fn(),
      onError: vi.fn(),
    }),
    { container },
  );
  const summary = screen.getByRole("grid", { name: "Summary" });
  await expect.element(summary).toBeVisible();
  const root = summary.element();
  const canvas = root.querySelector("canvas")!;
  await vi.waitFor(() => {
    expect(canvas.getContext("2d")!.getImageData(10, 10, 1, 1).data[0]).toBeGreaterThan(0);
    expect(canvas.getContext("2d")!.getImageData(10, 10, 1, 1).data[0]).toBeLessThan(255);
  });
  // Synthetic pointer events have no browser pointer to capture.
  using _capture = vi.spyOn(root, "setPointerCapture").mockImplementation(() => {});
  using _release = vi.spyOn(root, "releasePointerCapture").mockImplementation(() => {});
  using open = vi.spyOn(window, "open").mockReturnValue(null);
  const rect = canvas.getBoundingClientRect();
  const click = (clientX: number, clientY: number, shiftKey = false) =>
    act(() => {
      const init = { bubbles: true, pointerId: 1, button: 0, clientX, clientY, shiftKey };
      root.dispatchEvent(new PointerEvent("pointerdown", init));
      root.dispatchEvent(new PointerEvent("pointerup", init));
    });

  await click(rect.left + 76, rect.top + 30, true);
  expect(open).not.toHaveBeenCalled();

  // The edge cell, so the scrollbar press beside it clamps to the same cell.
  await click(rect.left + root.clientWidth - 5, rect.top + 30);
  expect(open).toHaveBeenCalledWith("https://example.com/", "_blank", "noopener,noreferrer");

  // Presses just past the cell area, where native scrollbars sit, beside edge cells.
  await click(rect.left + root.clientWidth + 3, rect.top + 30);
  await click(rect.left + 76, rect.top + root.clientHeight + 3);
  expect(open).toHaveBeenCalledTimes(1);

  root.focus();
  await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
  expect(open).toHaveBeenCalledTimes(1);
  await userEvent.keyboard("{Enter}");
  expect(open).toHaveBeenCalledTimes(2);
});

it("finds cells, reverses preview hides and saves a deleted track into a separate workbook", async () => {
  const zip = new JSZip();
  zip.file(
    "xl/workbook.xml",
    '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sample" sheetId="1" r:id="s"/></sheets></workbook>',
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    '<Relationships><Relationship Id="s" Target="worksheets/sheet1.xml" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet"/></Relationships>',
  );
  zip.file(
    "xl/worksheets/sheet1.xml",
    '<worksheet><sheetData><row r="1"><c r="A1"><v>42</v></c></row><row r="2"><c r="B2"><v>123</v></c></row><row r="3"><c r="C3"><v>456</v></c></row></sheetData></worksheet>',
  );
  const view = { digitWidth: 7, themeFonts: { major: "Calibri", minor: "Calibri" } };
  const client = () =>
    createWorkerClient<SheetMethods>(
      new Worker(new URL("./spreadsheet.worker.ts", import.meta.url), { type: "module" }),
    );
  const engine = client();
  const copy = client();
  try {
    const original = await zip.generateAsync({ type: "arraybuffer" });
    zip.file(
      "xl/worksheets/sheet1.xml",
      '<worksheet><sheetData><row r="2"><c r="B2"><v>123</v></c></row></sheetData></worksheet>',
    );
    await engine.call("open", {
      bytes: await zip.generateAsync({ type: "arraybuffer" }),
      original,
      view,
    });
    const search = { sheet: 0, query: "123", offset: 0 };
    expect((await engine.call("search", search)).hits).toEqual([
      { row: 1, column: 1, text: "123" },
    ]);
    const row = { sheet: 0, axis: "row", index: 1 } as const;
    await engine.call("track", { ...row, action: "hide" });
    expect((await engine.call("search", search)).total).toBe(0);
    await engine.call("track", { ...row, action: "restore" });
    const edited = await engine.call("track", {
      sheet: 0,
      axis: "column",
      index: 0,
      action: "delete",
    });
    await copy.call("open", { bytes: edited.copy!, view });
    expect((await copy.call("search", search)).hits).toEqual([{ row: 1, column: 0, text: "123" }]);
    expect((await copy.call("search", { ...search, query: "456" })).hits).toEqual([
      { row: 2, column: 1, text: "456" },
    ]);
  } finally {
    engine.close();
    copy.close();
  }
});
