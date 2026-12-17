import { DEFAULT_SERVER_SETTINGS, ProjectId, type ServerSettings } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import {
  listConnectorTools,
  supportsFeishu,
  matchesFeishuConnector,
  connectorAuthorization,
} from "./FeishuBaseConnection.ts";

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

it("refuses a project replacement or a disabled thread connector", () => {
  const project = ProjectId.make("example");
  const app = {
    enabled: true,
    transport: { type: "stdio", command: "node", args: ["app.js"], env: [] },
  } as const;
  const settings = { ...DEFAULT_SERVER_SETTINGS, mcpServers: { app } } satisfies ServerSettings;
  expect(matchesFeishuConnector(settings, "app", project)).toBe(true);
  expect(matchesFeishuConnector(settings, "app", project, { mcpServers: { app: false } })).toBe(
    false,
  );
  expect(
    matchesFeishuConnector(
      {
        ...settings,
        projectSettingsOverrides: {
          [project]: {
            mcpServers: { app: { ...app, transport: { ...app.transport, args: ["other.js"] } } },
          },
        },
      },
      "app",
      project,
    ),
  ).toBe(false);
});

it("keeps local consent available without forwarding untrusted links", () => {
  const value = {
    status: "NEEDS_CONSENT",
    authorization_url: "https://accounts.example.test/consent",
  };
  expect(connectorAuthorization(value)).toMatchObject({
    status: "needs_consent",
    authorizationUrl: null,
  });
  expect(connectorAuthorization(value, "https://accounts.example.test").authorizationUrl).toBe(
    value.authorization_url,
  );
  expect(connectorAuthorization(value, "https://other.example.test").status).toBe("unavailable");
  expect(
    connectorAuthorization({ ...value, authorization_url: "http://example.test/" }).status,
  ).toBe("unavailable");
});
