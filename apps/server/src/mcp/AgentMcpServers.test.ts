import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderDriverKind } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as AgentMcpServers from "./AgentMcpServers.ts";
import { parseClaudeJson, parseCodexToml } from "./AgentMcpServers.ts";

it("brings references along and leaves written secrets for the user", () => {
  const [server] = parseClaudeJson(
    JSON.stringify({
      mcpServers: {
        tracker: {
          type: "http",
          url: "https://tracker.example/mcp",
          headers: {
            Authorization: "Bearer sk-live-123",
            "X-Team": "${TEAM_ID}",
            "X-Key": "${KEY:-sk-live-456}",
            "X-Debug": "",
          },
        },
      },
    }),
  );
  assert.deepStrictEqual(server?.transport, {
    type: "http",
    url: "https://tracker.example/mcp",
    headers: [
      { name: "Authorization", value: "", sensitive: true },
      { name: "X-Team", value: "${TEAM_ID}", sensitive: false },
      { name: "X-Key", value: "", sensitive: true },
      { name: "X-Debug", value: "", sensitive: false },
    ],
  });
  assert.deepStrictEqual(server?.valuesToEnter, ["Authorization header", "X-Key header"]);
});

it("reads Codex's passed-through variables and bearer token as references", () => {
  const servers = parseCodexToml(`
[mcp_servers.notes]
command = "notes-mcp"
args = ["--stdio"]
env_vars = ["NOTES_HOME", "NOTES_TEAM", { name = "NOTES_LOG", source = "local" }]
cwd = "/srv"

[mcp_servers.notes.env]
NOTES_TEAM = "\${TEAM}"

[mcp_servers.tracker]
url = "https://tracker.example/mcp"
bearer_token_env_var = "TRACKER_TOKEN"
enabled = false
`);
  assert.deepStrictEqual(
    servers.map(({ name, transport, dropped, disabled }) => ({
      name,
      transport,
      dropped,
      disabled,
    })),
    [
      {
        name: "notes",
        transport: {
          type: "stdio",
          command: "notes-mcp",
          args: ["--stdio"],
          cwd: "/srv",
          // The value written out wins over the one passed through; an unset one is skipped.
          env: [
            { name: "NOTES_TEAM", value: "${TEAM}", sensitive: false },
            { name: "NOTES_HOME", value: "${NOTES_HOME:-}", sensitive: false },
            { name: "NOTES_LOG", value: "${NOTES_LOG:-}", sensitive: false },
          ],
        },
        dropped: [],
        disabled: false,
      },
      {
        name: "tracker",
        transport: {
          type: "http",
          url: "https://tracker.example/mcp",
          headers: [{ name: "Authorization", value: "Bearer ${TRACKER_TOKEN}", sensitive: false }],
        },
        dropped: [],
        disabled: true,
      },
    ],
  );
});

it.effect("lists a server several agents share once, with each file", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const home = yield* fs.makeTempDirectoryScoped();
    const notes = { command: "notes-mcp", args: [] };
    yield* fs.writeFileString(
      path.join(home, ".claude.json"),
      JSON.stringify({
        mcpServers: {
          notes,
          old: { type: "sse", url: "https://old.example" },
          live: { type: "ws", url: "wss://live.example" },
        },
      }),
    );
    yield* fs.makeDirectory(path.join(home, ".cursor"));
    // Cursor allows comments.
    yield* fs.writeFileString(
      path.join(home, ".cursor", "mcp.json"),
      `{ // mine\n "mcpServers": ${JSON.stringify({ notes })} }`,
    );
    const agentServers = yield* AgentMcpServers.AgentMcpServers;
    const { servers } = yield* agentServers.list.pipe(
      Effect.provideService(HostProcess.HomeDirectory, home),
      Effect.provideService(HostProcess.Environment, { CURSOR_CONFIG_DIR: path.join(home, "cli") }),
    );
    assert.deepStrictEqual(
      servers.map(({ name, unsupported, sources }) => ({ name, unsupported, sources })),
      [
        {
          name: "notes",
          unsupported: undefined,
          sources: [
            {
              agent: "Claude",
              driver: ProviderDriverKind.make("claudeAgent"),
              file: "~/.claude.json",
            },
            {
              agent: "Grok Build",
              driver: ProviderDriverKind.make("cursor"),
              file: "~/.cursor/mcp.json",
            },
          ],
        },
        {
          name: "old",
          unsupported: "sse",
          sources: [
            {
              agent: "Claude",
              driver: ProviderDriverKind.make("claudeAgent"),
              file: "~/.claude.json",
            },
          ],
        },
      ],
    );
  }).pipe(
    Effect.scoped,
    Effect.provide(AgentMcpServers.layer.pipe(Layer.provideMerge(NodeServices.layer))),
  ),
);

it.effect(
  "discovers enabled plugin servers without exposing credentials or merging distinct working directories",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped();
      const dir = path.join(home, "custom");
      for (const name of ["one", "two", "off"]) {
        const root = path.join(dir, "plugins", "cache", "market", name, "1");
        yield* fs.makeDirectory(path.join(root, ".codex-plugin"), { recursive: true });
        yield* fs.writeFileString(
          path.join(root, ".codex-plugin", "plugin.json"),
          JSON.stringify({ mcpServers: "./servers.json" }),
        );
        yield* fs.writeFileString(
          path.join(root, "servers.json"),
          JSON.stringify({
            mcpServers: {
              example: {
                command: "node",
                args: ["server.js"],
                cwd: ".",
                env: { TOKEN: "private-value" },
              },
            },
          }),
        );
      }
      yield* fs.writeFileString(
        path.join(dir, "config.toml"),
        '[plugins."one@market"]\nenabled=true\n[plugins."two@market"]\nenabled=true\n[plugins."off@market"]\nenabled=false',
      );
      const agent = yield* AgentMcpServers.AgentMcpServers;
      const { servers } = yield* agent.list.pipe(
        Effect.provideService(HostProcess.HomeDirectory, home),
        Effect.provideService(HostProcess.Environment, { CODEX_HOME: dir }),
      );
      assert.deepStrictEqual(
        servers.map(({ transport }) => transport?.type === "stdio" && transport.cwd),
        ["one", "two"].map((name) => path.join(dir, "plugins", "cache", "market", name, "1")),
      );
      const oldRoot = path.join(dir, "plugins", "cache", "market", "one", "0");
      const resolve = (command: string, codexHome = dir) =>
        AgentMcpServers.resolveImportedPluginTransport("example", {
          type: "stdio",
          cwd: oldRoot,
          command,
          args: ["server.js"],
          env: [],
        }).pipe(
          Effect.provideService(HostProcess.HomeDirectory, home),
          Effect.provideService(HostProcess.Environment, { CODEX_HOME: codexHome }),
          Effect.map((resolved) => resolved.cwd),
        );
      assert.strictEqual(
        yield* resolve("node"),
        path.join(dir, "plugins", "cache", "market", "one", "1"),
      );
      assert.strictEqual(yield* resolve("different-command"), oldRoot);
      if (path.sep === "/") {
        const shadow = path.join(home, "shadow");
        yield* fs.makeDirectory(shadow);
        yield* fs.symlink(path.join(dir, "plugins"), path.join(shadow, "plugins"));
        yield* fs.symlink(path.join(dir, "config.toml"), path.join(shadow, "config.toml"));
        assert.strictEqual(
          yield* resolve("node", shadow),
          path.join(shadow, "plugins", "cache", "market", "one", "1"),
        );
        assert.strictEqual(yield* resolve("different-command", shadow), oldRoot);
      }
      assert.strictEqual(
        servers[0]?.transport?.type === "stdio" && servers[0].transport.env[0]?.value,
        "",
      );
    }).pipe(
      Effect.scoped,
      Effect.provide(AgentMcpServers.layer.pipe(Layer.provideMerge(NodeServices.layer))),
    ),
);
