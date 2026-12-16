import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const PluginManifest = Schema.Struct({
  mcpServers: Schema.optional(
    Schema.Union([Schema.String, Schema.Record(Schema.String, Schema.Unknown)]),
  ),
});
const McpFile = Schema.Struct({ mcpServers: Schema.Record(Schema.String, Schema.Unknown) });
const decodeJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));
const decodePlugin = Schema.decodeUnknownEffect(PluginManifest);
const decodeMcpFile = Schema.decodeUnknownEffect(McpFile);

// 发现和共享使用相同的清单路径规则，只读配置，不执行插件。
export const readCodexPluginMcp = Effect.fn("readCodexPluginMcp")(function* (root: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const readJson = (file: string) => fs.readFileString(file).pipe(Effect.flatMap(decodeJson));
  const manifest = path.join(root, ".codex-plugin", "plugin.json");
  const { mcpServers } = yield* readJson(manifest).pipe(Effect.flatMap(decodePlugin));
  if (typeof mcpServers === "object") return { file: manifest, servers: mcpServers };
  const file = path.resolve(root, mcpServers ?? ".mcp.json");
  const relative = path.relative(root, file);
  if (
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative) ||
    !(yield* fs.exists(file))
  ) {
    return { file, servers: {} };
  }
  const config = yield* readJson(file).pipe(Effect.flatMap(decodeMcpFile));
  return { file, servers: config.mcpServers };
});
