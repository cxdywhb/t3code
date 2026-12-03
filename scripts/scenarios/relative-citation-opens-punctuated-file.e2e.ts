/// <reference lib="dom" />
// The DOM lib types the function this scenario runs in the page.
import { expect } from "e2e";

import { test, waitForReplayModel, WEB } from "./t3.ts";

const FILE = "reports/100% #1? draft.md";

test(
  "A relative Codex citation whose name has % # ? opens its file",
  WEB,
  async ({ t3, app, browser, screen }) => {
    const rows = Array.from({ length: 180 }, (_, i) => `| V${i} | Release notes |`);
    const report = [
      "## Version history",
      "",
      "| Version | Change |",
      "| --- | --- |",
      ...rows,
    ].join("\n");
    await browser.addInitScript(() => {
      localStorage.setItem("t3code:client-settings:v1", JSON.stringify({ language: "en" }));
    });
    const project = await t3.project("demo", { [FILE]: report });
    await waitForReplayModel(app.baseUrl!);
    // User messages render Codex directives through the same Markdown pipeline as replies.
    const thread = await t3.thread({
      project,
      title: "Citation",
      messages: [`See :codex-file-citation{path="${FILE}" line_range_start="155"}`],
    });
    await t3.open(thread);
    // A message sent through the CLI shows collapsed under its sender.
    await screen.getByRole("button", /^Agent See/).tap();

    const citation = screen.getByRole("link", /^100% #1\? draft\.md/);
    await expect(citation).toBeVisible();
    await citation.tap();
    await expect
      .poll(() =>
        browser.evaluate(() => {
          const target = document.querySelector("[data-preview-chunk] tr[data-file-link-reveal]");
          const rect = target?.getBoundingClientRect();
          return rect && rect.top >= 0 && rect.bottom <= window.innerHeight
            ? (target?.textContent ?? null)
            : null;
        }),
      )
      .toBe("V150Release notes");
    await screen.getByRole("button", "Show markdown source").tap();
    await expect(screen.getByRole("button", "Show rendered markdown")).toBeVisible();
    await citation.tap();
    await expect(screen.getByRole("button", "Show markdown source")).toBeVisible();
    // The file opens at its workspace path, so the tree selects it and no `.` crumb appears.
    await expect
      .poll(() =>
        browser.evaluate((path) => {
          for (const host of document.querySelectorAll("*")) {
            const row = host.shadowRoot?.querySelector(`[data-item-path="${path}"]`);
            if (row) return row.getAttribute("aria-selected");
          }
          return null;
        }, FILE),
      )
      .toBe("true");
    const crumbs = await browser.evaluate(() =>
      [...document.querySelectorAll("[data-file-crumb]")].map((crumb) => crumb.textContent?.trim()),
    );
    expect(crumbs).not.toContain(".");
    await app.screenshot("citation-opened");
  },
);
