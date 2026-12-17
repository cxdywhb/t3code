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
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { resolveImportedPluginCwd } from "../mcp/AgentMcpServers.ts";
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

export class FeishuBaseConnection extends Context.Service<
  FeishuBaseConnection,
  {
    readonly update: (input: FeishuBaseConnectionInput) => Effect.Effect<FeishuBaseConnectionState>;
    readonly prepareTask: Effect.Effect<{ instruction: string } | { error: string }>;
    readonly readForm: (url: string) => Effect.Effect<FeishuBaseFormResult>;
  }
>()("t3/feishuBase/FeishuBaseConnection") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const funnel = yield* FeishuFunnel;
  const lock = yield* Semaphore.make(1);
  const home = yield* HostProcess.HomeDirectory;
  const platform = yield* HostProcess.Platform;
  const env = yield* HostProcess.Environment;
  const settings = yield* ServerSettingsService;
  const cli = createFeishuCli(platform, env.PATH ?? "", home);
  yield* Effect.addFinalizer(() => Effect.sync(cli.close));

  // 只有用户明确选择连接器时才使用其授权，出错时不跨身份重试。
  const connectionSettings = settings.getSettings.pipe(
    Effect.map((current) => ({
      profile: current.feishuBaseCliProfile,
      connector: current.feishuBaseMcpServer,
      viaMcp: Boolean(current.feishuBaseMcpServer),
    })),
    Effect.orElseSucceed(() => null),
  );
  let activeLaunch: string | undefined;
  let authorizationOrigin: string | undefined;
  let client: Client | undefined;
  let tools = new Set<string>();
  let consentUrl: string | null = null;

  yield* Effect.addFinalizer(() =>
    Effect.promise(async () => {
      await client?.close().catch(() => undefined);
    }),
  );

  // 使用环境级配置，防止项目目录或任务内容指定要执行的命令。
  const readLaunch = Effect.fn("FeishuBaseConnection.readLaunch")(function* () {
    const current = yield* settings.getSettings.pipe(Effect.option);
    if (current._tag === "None") return null;
    const connectorName = current.value.feishuBaseMcpServer;
    if (!connectorName) return undefined;
    const configured = current.value.mcpServers[connectorName];
    if (!configured?.enabled) return undefined;
    const { servers } = expandEnvironmentReferences(
      [{ name: connectorName, transport: configured.transport }],
      (name) => env[name],
    );
    const transport = servers[0]?.transport;
    if (transport?.type !== "stdio") return null;
    const cwd = yield* resolveImportedPluginCwd(connectorName, transport).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.provideService(HostProcess.HomeDirectory, home),
      Effect.provideService(HostProcess.Environment, env),
    );
    return {
      command: transport.command,
      ...(cwd ? { cwd } : {}),
      args: [...transport.args],
      env: Object.fromEntries(transport.env.map(({ name, value }) => [name, value])),
    };
  });

  // 同一配置复用授权会话。停用或修改配置后，下次检查使用新设置。
  const getClient = Effect.fn("FeishuBaseConnection.getClient")(function* () {
    const launch = yield* readLaunch();
    const fingerprint = yield* encodeLaunch(launch ?? null).pipe(
      Effect.orElseSucceed(() => undefined),
    );
    if (client && fingerprint !== undefined && activeLaunch === fingerprint) return client;
    const previous = client;
    client = undefined;
    consentUrl = null;
    activeLaunch = fingerprint;
    const origin = launch?.env.T3_FEISHU_AUTHORIZATION_ORIGIN ?? env.T3_FEISHU_AUTHORIZATION_ORIGIN;
    authorizationOrigin = origin ? (URL.parse(origin)?.origin ?? "invalid") : undefined;
    if (previous) yield* Effect.promise(() => previous.close().catch(() => undefined));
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
    next.onclose = () => {
      if (client === next) client = undefined;
    };
    const opened = yield* Effect.promise(async (signal) => {
      try {
        await next.connect(transport, { signal, timeout: 15_000 });
        tools = await listConnectorTools(next, signal);
        return true;
      } catch {
        await transport.close().catch(() => undefined);
        return false;
      }
    });
    if (opened) client = next;
    return opened ? next : null;
  });

  // 补授权与初次连接使用不同的连接器工具，轮询期间保留补授权入口。
  const readConnection = Effect.fn("FeishuBaseConnection.readConnection")(function* (
    tool: ConnectorTool,
  ) {
    const current = yield* getClient();
    if (current === undefined) return connection("missing");
    if (current === null) return connection("unavailable", "FEISHU_CONNECTOR_MCP_UNAVAILABLE");
    if (!supportsFeishu(tools, tool))
      return connection("unavailable", "FEISHU_CONNECTOR_INCOMPATIBLE");
    const result = yield* Effect.tryPromise({
      try: (signal) =>
        current.callTool({ name: tool, arguments: {} }, CallToolResultSchema, {
          signal,
          timeout: 15_000,
        }),
      catch: () => "FEISHU_CONNECTOR_MCP_UNAVAILABLE" as const,
    }).pipe(Effect.option);
    if (result._tag === "None")
      return connection("unavailable", "FEISHU_CONNECTOR_MCP_UNAVAILABLE");
    const message = CallToolResultSchema.safeParse(result.value);
    if (!message.success) return connection("unavailable", "FEISHU_CONNECTOR_INVALID_STATUS");
    const decoded = message.data.structuredContent
      ? decodeConnection(message.data.structuredContent)
      : decodeConnectionJson(message.data.content.find((item) => item.type === "text")?.text);
    if (decoded._tag === "None")
      return connection("unavailable", "FEISHU_CONNECTOR_INVALID_STATUS");
    const value = decoded.value;
    const url = URL.parse(value.authorization_url ?? "");
    const authorizationUrl =
      url?.protocol === "https:" &&
      !url.username &&
      !url.password &&
      url.origin === authorizationOrigin
        ? url.href
        : null;
    // 本地连接器可自行打开浏览器。未配置信任源时只轮询状态，不把返回的链接交给前端。
    if (
      value.status === "AUTHORIZATION_IN_PROGRESS" &&
      authorizationOrigin === undefined &&
      url?.protocol === "https:" &&
      !url.username &&
      !url.password
    ) {
      consentUrl = null;
      return connection("authorizing");
    }
    if (value.authorization_url && authorizationUrl === null) {
      consentUrl = null;
      return connection("unavailable", "FEISHU_CONNECTOR_INVALID_AUTHORIZATION_ORIGIN");
    }
    if (value.status === "NEEDS_CONSENT") {
      consentUrl = authorizationUrl ?? consentUrl;
      return connection("needs_consent", null, consentUrl);
    }
    consentUrl = null;
    if (value.status === "READY") return connection("ready");
    if (value.status === "AUTHORIZATION_IN_PROGRESS")
      return connection("authorizing", null, authorizationUrl);
    if (value.status === "NOT_CONNECTED" || value.error?.code === "AUTHORIZATION_REQUIRED") {
      return connection("disconnected", value.error?.code ?? null);
    }
    return connection("unavailable", value.error?.code ?? "FEISHU_CONNECTOR_UNAVAILABLE");
  });

  // 显式选择的 MCP 保留原有授权和补授权流程。
  const checkConnector = Effect.fn("FeishuBaseConnection.checkConnector")(function* (
    action: Action,
  ) {
    const currentAuth = yield* readConnection("feishu_connection_status");
    const auth =
      action === "connect" && currentAuth.status === "needs_consent"
        ? yield* readConnection("feishu_request_consent")
        : action === "connect" && currentAuth.status === "disconnected"
          ? yield* readConnection("feishu_connect")
          : currentAuth;
    return auth;
  });

  // 分别检查飞书与公网。未登录飞书也能看到公网状态，并始终可关闭已有入口。
  const update = Effect.fn("FeishuBaseConnection.update")(function* (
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
        ? yield* Effect.promise(() => cli.check(false, config?.profile))
        : null;
    const auth = !config
      ? connection("unavailable", "SETTINGS_UNAVAILABLE")
      : viaMcp
        ? yield* checkConnector(action)
        : !cliVersion
          ? connection("missing", "CLI_MISSING")
          : cliVersion === "failed"
            ? connection("unavailable", "CLI_FAILED")
            : yield* Effect.promise(() => cli.check(action === "connect", config.profile));
    // 接收 Webhook 不读取表格，开启公网入口不依赖飞书读取权限。
    const ingress =
      stopped ?? (yield* funnel.refresh(action === "enable_funnel" ? action : "status"));
    return {
      ...(local?.cliProfiles ? { cliProfiles: local.cliProfiles } : {}),
      ...auth,
      ...ingress,
      ...(addError ? { error: addError } : {}),
      cliVersion,
      source: viaMcp ? ("mcp" as const) : ("cli" as const),
    } satisfies FeishuBaseConnectionState;
  }, lock.withPermits(1));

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
    const current = yield* getClient();
    if (!current || !supportsFeishu(tools))
      return { status: "unavailable", reason: "connector_unavailable" };
    const result = yield* Effect.tryPromise({
      try: (signal) =>
        current.callTool(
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
    }).pipe(Effect.option);
    if (result._tag === "None") return { status: "unavailable", reason: "connector_unavailable" };
    const message = CallToolResultSchema.safeParse(result.value);
    if (!message.success || message.data.isError)
      return { status: "unavailable", reason: "read_failed" };
    return readFeishuFormDetail(formLink.origin, {
      structuredContent: message.data.structuredContent,
      text: message.data.content.find((item) => item.type === "text")?.text,
    });
  }, lock.withPermits(1));

  // 无人值守只核验当前通道，不发起交互登录，也不借用其他账号。
  const prepareTask = Effect.gen(function* () {
    const config = yield* connectionSettings;
    if (!config) return { error: "无法读取飞书连接配置，任务已停止。请检查运行环境后重试。" };
    if (!config.connector && !config.profile) {
      return {
        instruction:
          "未指定飞书读取身份。仅处理 Webhook 提供的数据，不调用飞书接口。如需访问飞书，请提示用户先选择并授权飞书应用。",
      };
    }
    const auth = config.connector
      ? yield* checkConnector("status")
      : yield* Effect.promise(() => cli.check(false, config.profile));
    const channel = config.connector ? "MCP" : "CLI";
    if (auth.status === "missing" || auth.status === "unavailable") {
      return {
        error: `飞书 ${channel} 连接不可用，任务已停止。请在「环境自检」检查配置和启动路径，再检查连接并按需重新授权。`,
      };
    }
    if (auth.status !== "ready") {
      return {
        error: `飞书 ${channel} 授权无效或未完成，任务已停止。请在「环境自检」重新授权后重试。`,
      };
    }
    const identity = yield* encodeLaunch(config.connector ?? config.profile).pipe(Effect.orDie);
    const route = config.connector
      ? `仅使用 MCP ${identity} 的工具，禁止直接执行本机 CLI。`
      : `仅使用本机 lark-cli，指定 --profile ${identity} 和 --as user，禁止使用飞书 MCP。`;
    return {
      instruction: `飞书读写限制：${route}若工具缺失、调用失败或权限不足，立即停止并报告失败原因，提示用户检查该通道并重新授权。禁止切换身份、借用其他通道或自行登录。`,
    };
  }).pipe(lock.withPermits(1));

  return FeishuBaseConnection.of({ update, readForm, prepareTask });
});

export const layer = Layer.effect(FeishuBaseConnection, make);
