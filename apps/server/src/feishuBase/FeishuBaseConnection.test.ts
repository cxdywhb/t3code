import { expect, it } from "vite-plus/test";
import { listConnectorTools, supportsFeishu } from "./FeishuBaseConnection.ts";

it("checks all tool pages and requires login tools only for the requested action", async () => {
  const tools = await listConnectorTools(
    {
      getServerCapabilities: () => ({ tools: {} }),
      listTools: async (params) =>
        params?.cursor === "next"
          ? { tools: [{ name: "feishu_cli", inputSchema: { type: "object" } }] }
          : {
              tools: [{ name: "feishu_connection_status", inputSchema: { type: "object" } }],
              nextCursor: "next",
            },
    },
    new AbortController().signal,
  );
  expect(supportsFeishu(tools)).toBe(true);
  expect(supportsFeishu(tools, "feishu_connect")).toBe(false);
  expect(supportsFeishu(tools, "feishu_request_consent")).toBe(false);
});

it("rejects unrelated tools and incomplete connectors before authorization", () => {
  expect(supportsFeishu(new Set(["search", "feishu_connect"]), "feishu_connect")).toBe(false);
  expect(supportsFeishu(new Set(["feishu_connection_status"]))).toBe(false);
});
