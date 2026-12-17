import { createFeishuCli } from "./FeishuCli.ts";
import { FeishuFunnel } from "./FeishuFunnel.ts";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from "@modelcontextprotocol/sdk/client/stdio.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import {
  feishuBaseFormLink,
  type FeishuBaseConnectionInput,
  type FeishuBaseConnectionState,
  type FeishuBaseFormResult,
  type ProjectId,
  type ThreadToolOverrides,
  type ServerSettings,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { resolveAgentTools } from "../mcp/resolveAgentTools.ts";
import { resolveImportedPluginTransport } from "../mcp/AgentMcpServers.ts";
import { expandEnvironmentReferences } from "../mcp/mcpEnvironmentReferences.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { readFeishuFormDetail } from "./formDetail.ts";

const connectionSchema = Schema.Struct({
  status: Schema.optionalKey(Schema.String),
  authorization_url: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(Schema.Struct({ code: Schema.String })),
});
const encodeLaunch = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const decodeConnection = Schema.decodeUnknownOption(connectionSchema);
const decodeConnectionJson = Schema.decodeUnknownOption(Schema.fromJsonString(connectionSchema));

type Action = "status" | "connect" | "enable_funnel" | "disable_funnel";
type ConnectorTool = "feishu_connection_status" | "feishu_connect" | "feishu_request_consent";
type Connection = Pick<FeishuBaseConnectionState, "status" | "authorizationUrl" | "error">;
const connection = (
  status: Connection["status"],
  error: string | null = null,
  authorizationUrl: string | null = null,
): Connection => ({ status, authorizationUrl, error });

// 仅读取选中服务公开的工具，不能从服务名称判断它是否支持飞书。
export async function listConnectorTools(
  client: Pick<Client, "getServerCapabilities" | "listTools">,
  signal: AbortSignal,
) {
  const names = new Set<string>();
  if (!client.getServerCapabilities()?.tools) return names;
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await client.listTools(cursor ? { cursor } : {}, { signal: deadline });
    for (const tool of page.tools) names.add(tool.name);
    cursor = page.nextCursor;
    if (cursor && seen.has(cursor)) throw new Error("Repeated MCP tools cursor");
    if (cursor) seen.add(cursor);
  } while (cursor);
  return names;
}

// 登录和补授权按需检查，已登录的服务可以只提供状态和读取工具。
export function supportsFeishu(
  tools: ReadonlySet<string>,
  action: ConnectorTool = "feishu_connection_status",
) {
  return tools.has("feishu_connection_status") && tools.has("feishu_cli") && tools.has(action);
}

export function matchesFeishuConnector(
  settings: ServerSettings,
  name: string,
  projectId: ProjectId,
  overrides?: ThreadToolOverrides,
) {
  const configured = settings.mcpServers[name];
  if (!configured?.enabled) return false;
  const effective = resolveAgentTools(settings, projectId, overrides).servers.find(
    (server) => server.name === name,
  );
  return effective?.transport === configured.transport;
}

export function connectorAuthorization(
  value: {
    readonly status?: string;
    readonly authorization_url?: string;
    readonly error?: { readonly code: string };
  },
  origin?: string,
): Connection {
  const url = URL.parse(value.authorization_url ?? "");
  const safe = url?.protocol === "https:" && !url.username && !url.password;
  if (value.authorization_url && (!safe || (origin !== undefined && url?.origin !== origin)))
    return connection("unavailable", "FEISHU_CONNECTOR_INVALID_AUTHORIZATION_ORIGIN");
  // 本地连接器可自行打开浏览器，只有显式信任的来源才向客户端返回链接。
  const link = safe && url?.origin === origin ? url.href : null;
  if (value.status === "NEEDS_CONSENT") return connection("needs_consent", null, link);
  if (value.status === "READY") return connection("ready");
  if (value.status === "AUTHORIZATION_IN_PROGRESS") return connection("authorizing", null, link);
  if (value.status === "NOT_CONNECTED" || value.error?.code === "AUTHORIZATION_REQUIRED")
    return connection("disconnected", value.error?.code ?? null);
  return connection("unavailable", value.error?.code ?? "FEISHU_CONNECTOR_UNAVAILABLE");
}

export class FeishuBaseConnection extends Context.Service<
  FeishuBaseConnection,
  {
    readonly update: (input: FeishuBaseConnectionInput) => Effect.Effect<FeishuBaseConnectionState>;
    readonly prepareTask: (
      projectId: ProjectId,
      overrides?: ThreadToolOverrides,
    ) => Effect.Effect<{ instruction: string } | { error: string }>;
    readonly readForm: (url: string) => Effect.Effect<FeishuBaseFormResult>;
  }
>()("t3/feishuBase/FeishuBaseConnection") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const funnel = yield* FeishuFunnel;
  const lock = yield* Semaphore.make(1);
  const interactive = yield* Semaphore.make(1);
  const home = yield* HostProcess.HomeDirectory;
  const platform = yield* HostProcess.Platform;
  const env = yield* HostProcess.Environment;
  const settings = yield* ServerSettingsService;
  const cli = createFeishuCli(platform, env, home);
  yield* Effect.addFinalizer(() => Effect.sync(cli.close));

  // 只有用户明确选择连接器时才使用其授权，出错时不跨身份重试。
  const connectionSettings = settings.getSettings.pipe(
    Effect.map((current) => ({
      current,
      profile: current.feishuBaseCliProfile,
      connector: current.feishuBaseMcpServer,
      viaMcp: Boolean(current.feishuBaseMcpServer),
    })),
    Effect.orElseSucceed(() => null),
  );
  let session:
    | {
        client: Client;
        fingerprint: string | undefined;
        authorizationOrigin: string | undefined;
        tools: ReadonlySet<string>;
      }
    | undefined;
  const resetClient = Effect.promise(async () => {
    const previous = session;
    session = undefined;
    await previous?.client.close().catch(() => undefined);
  });
  const dropFailedClient = (failed: Client) =>
    Effect.suspend(() => (session?.client === failed ? resetClient : Effect.void)).pipe(
      lock.withPermits(1),
    );

  yield* Effect.addFinalizer(() => resetClient);

  const readLaunch = Effect.fn("FeishuBaseConnection.readLaunch")(function* (
    current: ServerSettings,
  ) {
    const connectorName = current.feishuBaseMcpServer;
    if (!connectorName) return undefined;
    const configured = current.mcpServers[connectorName];
    if (!configured?.enabled) return undefined;
    if (configured.transport.type !== "stdio") return null;
    const resolved = yield* resolveImportedPluginTransport(
      connectorName,
      configured.transport,
    ).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.provideService(HostProcess.HomeDirectory, home),
      Effect.provideService(HostProcess.Environment, env),
    );
    const { servers } = expandEnvironmentReferences(
      [{ name: connectorName, transport: resolved }],
      (name) => env[name],
    );
    const transport = servers[0]?.transport;
    if (transport?.type !== "stdio") return null;
    const cwd = transport.cwd;
    return {
      command: transport.command,
      ...(cwd ? { cwd } : {}),
      args: [...transport.args],
      env: Object.fromEntries(transport.env.map(({ name, value }) => [name, value])),
    };
  });

  // 同一配置复用授权会话。停用或修改配置后，下次检查使用新设置。
  const getClient = Effect.fn("FeishuBaseConnection.getClient")(function* (config: ServerSettings) {
    const launch = yield* readLaunch(config);
    const fingerprint = yield* encodeLaunch(launch ?? null).pipe(
      Effect.orElseSucceed(() => undefined),
    );
    if (session && fingerprint !== undefined && session.fingerprint === fingerprint) return session;
    yield* resetClient;
    const origin = launch?.env.T3_FEISHU_AUTHORIZATION_ORIGIN ?? env.T3_FEISHU_AUTHORIZATION_ORIGIN;
    const authorizationOrigin = origin ? (URL.parse(origin)?.origin ?? "invalid") : undefined;

    if (!launch) return launch;

    const transport = new StdioClientTransport({
      ...launch,
      stderr: "ignore",
      env: {
        ...getDefaultEnvironment(),
        PATH: [path.join(home, ".local", "bin"), "/opt/homebrew/bin", env.PATH ?? ""].join(
          platform === "win32" ? ";" : ":",
        ),
        ...launch.env,
      },
    });
    const next = new Client({ name: "t3code-feishu-base", version: "1" });
    let closed = false;
    next.onclose = () => {
      closed = true;
      if (session?.client === next) session = undefined;
    };
    const tools = yield* Effect.promise(async (signal) => {
      try {
        await next.connect(transport, { signal, timeout: 15_000 });
        return await listConnectorTools(next, signal);
      } catch {
        await transport.close().catch(() => undefined);
        return null;
      }
    });
    if (!tools || closed) return null;
    session = { client: next, fingerprint, tools, authorizationOrigin };
    return session;
  }, lock.withPermits(1));

  // 补授权与初次连接使用不同的连接器工具，轮询期间保留补授权入口。
  const readConnection = Effect.fn("FeishuBaseConnection.readConnection")(function* (
    config: ServerSettings,
    tool: ConnectorTool,
  ) {
    const current = yield* getClient(config);
    if (current === undefined) return connection("missing");
    if (current === null) return connection("unavailable", "FEISHU_CONNECTOR_MCP_UNAVAILABLE");
    if (!supportsFeishu(current.tools, tool))
      return connection("unavailable", "FEISHU_CONNECTOR_INCOMPATIBLE");
    const result = yield* Effect.tryPromise({
      try: (signal) =>
        current.client.callTool({ name: tool, arguments: {} }, CallToolResultSchema, {
          signal,
          timeout: 15_000,
        }),
      catch: () => "FEISHU_CONNECTOR_MCP_UNAVAILABLE" as const,
    }).pipe(
      Effect.onError(() => dropFailedClient(current.client)),
      Effect.option,
    );
    if (result._tag === "None")
      return connection("unavailable", "FEISHU_CONNECTOR_MCP_UNAVAILABLE");
    const message = CallToolResultSchema.safeParse(result.value);
    if (!message.success) return connection("unavailable", "FEISHU_CONNECTOR_INVALID_STATUS");
    const decoded = message.data.structuredContent
      ? decodeConnection(message.data.structuredContent)
      : decodeConnectionJson(message.data.content.find((item) => item.type === "text")?.text);
    if (decoded._tag === "None")
      return connection("unavailable", "FEISHU_CONNECTOR_INVALID_STATUS");
    return connectorAuthorization(decoded.value, current.authorizationOrigin);
  });

  const checkConnector = Effect.fn("FeishuBaseConnection.checkConnector")(function* (
    config: ServerSettings,
    action: Action,
  ) {
    const current = yield* readConnection(config, "feishu_connection_status");
    if (action !== "connect") return current;
    if (current.status === "needs_consent") {
      const consent = yield* readConnection(config, "feishu_request_consent");
      return consent.status === "needs_consent" && !consent.authorizationUrl
        ? connection("authorizing")
        : consent;
    }
    if (
      current.status === "disconnected" ||
      (current.status === "unavailable" && current.error === "FEISHU_CONNECTOR_UNAVAILABLE")
    )
      return yield* readConnection(config, "feishu_connect");
    return current;
  });

  // 分别检查飞书与公网。未登录飞书也能看到公网状态，并始终可关闭已有入口。
  const updateConnection = Effect.fn("FeishuBaseConnection.update")(function* (
    input: FeishuBaseConnectionInput,
  ) {
    const action = input.action === "add_app" ? "status" : input.action;
    const stopped = action === "disable_funnel" ? yield* funnel.refresh("disable_funnel") : null;
    const config = yield* connectionSettings;
    const viaMcp = config?.viaMcp;
    const cliVersion = yield* Effect.promise(cli.version);
    const addError =
      input.action === "add_app" && config && cliVersion && cliVersion !== "failed"
        ? yield* Effect.promise(() => cli.addApp(input.appId, input.secret))
        : null;
    // 使用 MCP 时也列出可切换的本地应用，不触发 CLI 登录。
    const local =
      viaMcp && cliVersion && cliVersion !== "failed"
        ? yield* Effect.promise(() => cli.profiles().catch(() => []))
        : null;
    const auth = !config
      ? connection("unavailable", "SETTINGS_UNAVAILABLE")
      : viaMcp
        ? yield* checkConnector(config.current, action)
        : !cliVersion
          ? connection("missing", "CLI_MISSING")
          : cliVersion === "failed"
            ? connection("unavailable", "CLI_FAILED")
            : yield* Effect.promise(() => cli.check(action === "connect", config.profile));
    // 接收 Webhook 不读取表格，开启公网入口不依赖飞书读取权限。
    const ingress =
      stopped ?? (yield* funnel.refresh(action === "enable_funnel" ? action : "status"));
    return {
      ...(local ? { cliProfiles: local } : {}),
      ...auth,
      ...ingress,
      ...(addError ? { error: addError } : {}),
      cliVersion,
      source: viaMcp ? ("mcp" as const) : ("cli" as const),
    } satisfies FeishuBaseConnectionState;
  });

  // 只使用运行环境已选定的身份查询表单，不在不同授权之间切换。
  const readForm = Effect.fn("FeishuBaseConnection.readForm")(function* (
    url: string,
  ): Effect.fn.Return<FeishuBaseFormResult> {
    const formLink = feishuBaseFormLink(url);
    if (!formLink) return { status: "unavailable", reason: "invalid_link" };
    const config = yield* connectionSettings;
    const viaMcp = config?.viaMcp;
    if (!config) return { status: "unavailable", reason: "connector_unavailable" };
    if (!viaMcp)
      return yield* Effect.promise(() =>
        cli.readForm(formLink.origin, formLink.token, config.profile),
      );
    return yield* readConnectorForm(config.current, formLink);
  });

  const readConnectorForm = Effect.fn("FeishuBaseConnection.readConnectorForm")(function* (
    config: ServerSettings,
    formLink: NonNullable<ReturnType<typeof feishuBaseFormLink>>,
  ): Effect.fn.Return<FeishuBaseFormResult> {
    const current = yield* getClient(config);
    if (!current || !supportsFeishu(current.tools))
      return { status: "unavailable", reason: "connector_unavailable" };
    const result = yield* Effect.tryPromise({
      try: (signal) =>
        current.client.callTool(
          {
            name: "feishu_cli",
            arguments: {
              arguments: ["base", "+form-detail", "--share-token", formLink.token, "--as", "user"],
            },
          },
          CallToolResultSchema,
          { signal, timeout: 30_000 },
        ),
      catch: () => "FEISHU_CONNECTOR_MCP_UNAVAILABLE" as const,
    }).pipe(
      Effect.onError(() => dropFailedClient(current.client)),
      Effect.option,
    );
    if (result._tag === "None") return { status: "unavailable", reason: "connector_unavailable" };
    const message = CallToolResultSchema.safeParse(result.value);
    if (!message.success || message.data.isError)
      return { status: "unavailable", reason: "read_failed" };
    return readFeishuFormDetail(formLink.origin, {
      structuredContent: message.data.structuredContent,
      text: message.data.content.find((item) => item.type === "text")?.text,
    });
  });

  // 无人值守只核验当前通道，不发起交互登录，也不借用其他账号。
  const prepareTask = Effect.fn("FeishuBaseConnection.prepareTask")(function* (
    projectId: ProjectId,
    overrides?: ThreadToolOverrides,
  ) {
    const config = yield* connectionSettings;
    if (!config)
      return { error: "Could not read Feishu settings. Check the task environment and retry." };
    if (!config.connector && !config.profile) {
      return {
        instruction:
          "Use only the webhook payload. Do not call Feishu APIs. If more data is needed, ask the user to select and authorize a Feishu app first.",
      };
    }
    if (
      config.connector &&
      !matchesFeishuConnector(config.current, config.connector, projectId, overrides)
    )
      return {
        error:
          "The selected Feishu MCP server is disabled or overridden for this task. Check project and thread tools.",
      };
    const auth = config.connector
      ? yield* checkConnector(config.current, "status")
      : yield* Effect.promise(() => cli.verify(config.profile!));
    const channel = config.connector ? "MCP" : "CLI";
    if (auth.status === "missing" || auth.status === "unavailable") {
      return {
        error: `Feishu ${channel} is unavailable. Check the configuration and launch path in Environment checks.`,
      };
    }
    if (auth.status !== "ready") {
      return {
        error: `Feishu ${channel} authorization is missing or expired. Reauthorize in Environment checks and retry.`,
      };
    }
    const identity = yield* encodeLaunch(config.connector ?? config.profile).pipe(Effect.orDie);
    const route = config.connector
      ? `Use only the MCP server ${identity}. Do not run the local CLI.`
      : `Use only local lark-cli with --profile ${identity} and --as user. Do not use Feishu MCP.`;
    return {
      instruction: `Feishu access: ${route} If tools are missing, a call fails or access is denied, stop and report the reason. Ask the user to check access and reauthorize. Never switch identities or channels or sign in yourself.`,
    };
  });

  const update = (input: FeishuBaseConnectionInput) =>
    input.action === "connect" || input.action === "add_app"
      ? updateConnection(input).pipe(interactive.withPermits(1))
      : updateConnection(input);
  return FeishuBaseConnection.of({ update, readForm, prepareTask });
});

export const layer = Layer.effect(FeishuBaseConnection, make);
