import { ProviderDriverKind, type McpServerConfig } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { configOf, draftOf, draftProblem } from "./mcpServerForm.logic";

import { pluginDirectoryChange } from "./toolsSettings.logic";

const saved: McpServerConfig = {
  enabled: false,
  transport: {
    type: "http",
    url: "https://tracker.example/mcp",
    headers: [{ name: "Authorization", value: "", sensitive: true, valueRedacted: true }],
    oauth: { clientId: "t3" },
  },
};

describe("MCP server form", () => {
  it("updates only the folder of a matching enabled plugin and keeps the saved configuration", () => {
    const root = "/home/user/.codex/plugins/cache/store/example/";
    const transport = {
      type: "stdio",
      command: "uv",
      args: ["run"],
      env: [],
      cwd: root + "1.0",
    } as const;
    const config = { enabled: false, transport };
    const source = { agent: "Codex", driver: ProviderDriverKind.make("codex"), file: ".mcp.json" };
    const server = {
      name: "example",
      sources: [source],
      dropped: [],
      valuesToEnter: [],
      transport: { ...transport, cwd: root + "1.1" },
    };
    const nested = (version: string) => ({
      ...transport,
      cwd: root + version + "/lib",
      args: ["run", root + version + "/server.js"],
    });
    expect(
      pluginDirectoryChange(
        { ...server, transport: nested("1.1") },
        { enabled: true, transport: nested("1.0") },
      )?.transport,
    ).toEqual(nested("1.1"));
    const change = pluginDirectoryChange(server, config);
    expect(change).toEqual({ from: "1.0", to: "1.1", transport: server.transport });
    const updated = configOf(draftOf(server.name, change?.transport), config);
    expect(updated).toEqual({ enabled: false, transport: server.transport });
    expect(pluginDirectoryChange(server, updated)).toBeUndefined();
    expect(
      pluginDirectoryChange({ ...server, sources: [{ ...source, disabled: true }] }, config),
    ).toBeUndefined();
    expect(
      pluginDirectoryChange(
        { ...server, transport: { ...server.transport, args: ["other"] } },
        config,
      ),
    ).toBeUndefined();
    expect(
      pluginDirectoryChange(
        { ...server, transport: { ...server.transport, cwd: "/plugins/cache/store/other/1.1" } },
        config,
      ),
    ).toBeUndefined();
  });

  it("keeps a saved secret, moves it on a rename, and keeps what the form doesn't edit", () => {
    const draft = draftOf("tracker", saved.transport);
    expect(configOf(draft, saved)).toEqual(saved);

    const renamed = {
      ...draft,
      variables: draft.variables.map((variable) => ({ ...variable, name: "X-Api-Key" })),
    };
    expect(configOf(renamed, saved).transport).toMatchObject({
      headers: [
        {
          name: "X-Api-Key",
          valueRedacted: true,
          storedAs: { server: "tracker", variable: "Authorization" },
        },
      ],
    });
  });

  it("keeps arguments exactly unless they're edited", () => {
    const args = ["--label", "", "two\nlines"];
    const draft = draftOf("notes", {
      type: "stdio",
      command: "notes-mcp",
      cwd: "/plugin",
      args,
      env: [],
    });
    expect(configOf(draft).transport).toMatchObject({ args, cwd: "/plugin" });
    expect(configOf({ ...draft, args: "--label\nnew" }).transport).toMatchObject({
      args: ["--label", "new"],
    });
  });

  it("saves a registered OAuth client, keeping its saved secret", () => {
    const withClient: McpServerConfig = {
      enabled: true,
      transport: {
        type: "http",
        url: "https://gmailmcp.googleapis.com/mcp/v1",
        headers: [],
        oauth: {
          clientId: "1234.apps.googleusercontent.com",
          clientSecret: { value: "", sensitive: true, valueRedacted: true },
        },
      },
    };
    expect(configOf(draftOf("gmail", withClient.transport), withClient)).toEqual(withClient);
    const cleared = draftOf("gmail", withClient.transport);
    expect(
      configOf({ ...cleared, oauth: { ...cleared.oauth, manual: false } }).transport,
    ).not.toHaveProperty("oauth");
  });

  it("asks for a value an import left behind", () => {
    const draft = draftOf("tracker", {
      type: "http",
      url: "https://tracker.example/mcp",
      headers: [{ name: "Authorization", value: "", sensitive: true }],
    });
    expect(draftProblem(draft, new Set())).toMatchObject({ field: "variable", reason: "value" });
  });

  it("accepts a URL that comes from an environment variable", () => {
    const draft = draftOf("tracker", {
      type: "http",
      url: "${MCP_URL:-https://tracker.example/mcp}",
      headers: [],
    });
    expect(draftProblem(draft, new Set())).toBeUndefined();
    expect(
      draftProblem({ ...draft, url: "https://mcp.${MCP_DOMAIN}:${MCP_PORT}/mcp" }, new Set()),
    ).toBeUndefined();
    expect(
      draftProblem({ ...draft, url: "https://mcp.1${MCP_DOMAIN}:8${MCP_PORT}/mcp" }, new Set()),
    ).toBeUndefined();
    expect(
      draftProblem({ ...draft, url: "tracker.example/mcp?token=${MCP_TOKEN}" }, new Set()),
    ).toMatchObject({ field: "url", reason: "invalid" });
  });

  it("validates URLs in browsers without URL.canParse", () => {
    const canParse = vi.spyOn(URL, "canParse").mockImplementation(() => {
      throw new TypeError("URL.canParse is not a function");
    });
    try {
      const draft = draftOf("tracker", saved.transport);
      expect(draftProblem(draft, new Set())).toBeUndefined();
      expect(
        draftProblem(
          { ...draft, oauth: { ...draft.oauth, manual: true, issuer: "ftp://issuer.example" } },
          new Set(),
        ),
      ).toMatchObject({ field: "issuer", reason: "invalid" });
    } finally {
      canParse.mockRestore();
    }
  });
});
