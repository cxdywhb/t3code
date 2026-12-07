import { buildGlobalAgentInstructions } from "@t3tools/provider-core/server/runtimeInstructions";
import * as NodeAssert from "node:assert/strict";
import { describe, it } from "vite-plus/test";

import {
  buildCodexAdditionalContext,
  buildCodexGlobalAgentContext,
  CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
} from "./CodexDeveloperInstructions.ts";

describe("buildCodexAdditionalContext", () => {
  describe.each([
    { model: "custom-model", modelName: "Custom 🦊 Model", reasoningEffort: "xhigh" },
  ])("with runtime $model", (runtime) => {
    it.each([{ browser: true, device: true }])(
      "keeps every entry within Codex's per-entry cap with tools %j",
      (availability) => {
        const context = buildCodexAdditionalContext(runtime, availability);

        for (const [key, entry] of Object.entries(context)) {
          // Codex counts ceil(UTF-8 bytes / 4) tokens, excluding keys and wrappers.
          const bytes = Buffer.byteLength(entry.value, "utf8");
          const limit = CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES;
          NodeAssert.ok(
            bytes <= limit,
            `${key}: ${bytes} UTF-8 bytes exceeds Codex's ${limit}-byte per-entry cap by ${bytes - limit} bytes; split the instructions into separate entries to avoid silent truncation`,
          );
        }
      },
    );
  });
});

describe("Codex global AGENTS.md", () => {
  it("splits Chinese and emoji without truncating or breaking code points", () => {
    const content = "规则 🦊\n".repeat(2000);
    const entries = Object.entries(buildCodexGlobalAgentContext(content)).sort(([a], [b]) =>
      a.localeCompare(b),
    );
    NodeAssert.ok(entries.length > 1);
    NodeAssert.equal(
      entries.map(([, entry]) => entry.value).join(""),
      buildGlobalAgentInstructions(content),
    );
    for (const [, entry] of entries) {
      NodeAssert.ok(
        Buffer.byteLength(entry.value, "utf8") <= CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
      );
      NodeAssert.ok(entry.value.isWellFormed());
    }
    NodeAssert.deepEqual(buildCodexGlobalAgentContext(undefined), {});
    NodeAssert.match(
      buildCodexGlobalAgentContext("").t3_global_agents_01!.value,
      /Ignore earlier global_agents_md blocks/,
    );
  });
});
