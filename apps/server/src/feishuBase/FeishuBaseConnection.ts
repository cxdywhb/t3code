import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from "@modelcontextprotocol/sdk/client/stdio.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import {
  feishuBaseFormLink,
  type FeishuBaseConnectionState,
  type FeishuBaseFormResult,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { RelayClient } from "@t3tools/shared/relayClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import { HttpClient } from "effect/http";

import * as CliTokenManager from "../cloud/CliTokenManager.ts";
import { CloudLink } from "../cloud/CloudLink.ts";
import { hasCloudPublicConfig } from "../cloud/publicConfig.ts";
import { expandEnvironmentReferences } from "../mcp/mcpEnvironmentReferences.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ManagedLimits from "../policy/managedLimits.ts";
import { ScheduledTaskWebhookOrigin } from "../scheduledTasks/ScheduledTaskService.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { readFeishuFormDetail } from "./formDetail.ts";

const decodeManifest = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      mcpServers: Schema.Record(
        Schema.String,
        Schema.Struct({
          command: Schema.String,
          args: Schema.optionalKey(Schema.Array(Schema.String)),
          env: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
        }),
      ),
    }),
  ),
);
const connectionSchema = Schema.Struct({
  status: Schema.optionalKey(Schema.String),
  authorization_url: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(Schema.Struct({ code: Schema.String })),
});
const encodeLaunch = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const decodeConnection = Schema.decodeUnknownOption(connectionSchema);
const decodeConnectionJson = Schema.decodeUnknownOption(Schema.fromJsonString(connectionSchema));

type Action = "status" | "connect" | "authorize_t3_connect";
type ConnectorTool = "feishu_connection_status" | "feishu_connect" | "feishu_request_consent";
type Connection = Pick<FeishuBaseConnectionState, "status" | "authorizationUrl" | "error">;
const connection = (
  status: Connection["status"],
  error: string | null = null,
  authorizationUrl: string | null = null,
): Connection => ({ status, authorizationUrl, error });

export class FeishuBaseConnection extends Context.Service<
  FeishuBaseConnection,
  {
    readonly update: (action: Action) => Effect.Effect<FeishuBaseConnectionState>;
    readonly readForm: (url: string) => Effect.Effect<FeishuBaseFormResult>;
  }
>()("t3/feishuBase/FeishuBaseConnection") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const policy = yield* ManagedPolicy.ManagedPolicy;
  const readManagedOrigin = yield* ScheduledTaskWebhookOrigin;
  const lock = yield* Semaphore.make(1);
  const scope = yield* Scope.Scope;
  const httpClient = yield* HttpClient.HttpClient;
  const cloudLink = yield* CloudLink;
  const relayClient = yield* RelayClient;
  const home = yield* HostProcess.HomeDirectory;
  const platform = yield* HostProcess.Platform;
  const env = yield* HostProcess.Environment;
  const settings = yield* ServerSettingsService;
  let activeLaunch: string | undefined;
  let authorizationOrigin: string | undefined;
  let client: Client | undefined;
  let consentUrl: string | null = null;
  let connectAuthorization: FeishuBaseConnectionState["connectAuthorization"];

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
    if (connectorName) {
      const configured = current.value.mcpServers[connectorName];
      if (!configured?.enabled) return undefined;
      const { servers } = expandEnvironmentReferences(
        [{ name: connectorName, transport: configured.transport }],
        (name) => env[name],
      );
      const transport = servers[0]?.transport;
      if (transport?.type !== "stdio") return null;
      return {
        command: transport.command,
        ...(transport.cwd ? { cwd: transport.cwd } : {}),
        args: [...transport.args],
        env: Object.fromEntries(transport.env.map(({ name, value }) => [name, value])),
      };
    }

    const manifestPath = env.T3_FEISHU_CONNECTOR_CONFIG;
    if (!manifestPath) return undefined;
    if (!path.isAbsolute(manifestPath)) return null;
    const raw = yield* fs.readFileString(manifestPath).pipe(Effect.orElseSucceed(() => ""));
    const manifest = decodeManifest(raw);
    if (manifest._tag === "None") return null;
    const entry = manifest.value.mcpServers[env.T3_FEISHU_CONNECTOR_NAME || "feishu-connector"];
    if (!entry?.command) return null;
    const cwd = path.dirname(manifestPath);
    return {
      command: entry.command,
      args: [...(entry.args ?? [])],
      cwd,
      env: { PLUGIN_ROOT: cwd, ...entry.env } as Record<string, string>,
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
    authorizationOrigin = URL.parse(
      launch?.env.T3_FEISHU_AUTHORIZATION_ORIGIN ?? env.T3_FEISHU_AUTHORIZATION_ORIGIN ?? "",
    )?.origin;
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
    const opened = yield* Effect.promise(async () => {
      try {
        await next.connect(transport, { timeout: 15_000 });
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

  // 授权等待跨越多个 RPC，由服务生命周期管理，并供重新打开页面后继续查询。
  const authorizeT3Connect = Effect.fn("FeishuBaseConnection.authorizeT3Connect")(
    function* () {
      const { token } = yield* CliTokenManager.deviceAuthorizationLogin(
        Effect.fnUntraced(function* (prompt) {
          const url = URL.parse(prompt.verificationUriComplete ?? prompt.verificationUri);
          if (url?.protocol !== "https:" || url.username || url.password) {
            return yield* Effect.fail("Invalid T3 Connect authorization URL");
          }
          connectAuthorization = {
            status: "awaiting_approval",
            url: url.href,
            code: prompt.userCode,
          };
        }),
      ).pipe(Effect.provideService(HttpClient.HttpClient, httpClient));
      connectAuthorization = { status: "linking" };
      if (!(yield* readManagedOrigin).relayHookBaseUrl) {
        const executable = yield* relayClient.resolve;
        if (executable.status !== "available") yield* relayClient.install;
        yield* cloudLink.enableManagedLinkAfterAuthorization(token);
      }
      connectAuthorization = (yield* readManagedOrigin).relayHookBaseUrl
        ? undefined
        : { status: "failed" };
    },
    Effect.catch((error) =>
      Effect.sync(() => {
        connectAuthorization = { status: "failed" };
      }).pipe(
        Effect.andThen(
          Effect.logWarning("Unable to authorize T3 Connect for Feishu Base", {
            error:
              typeof error === "object" && error !== null && "_tag" in error
                ? error._tag
                : "unknown",
          }),
        ),
      ),
    ),
  );

  // 仅在 飞书连接器已准备好且环境允许公开 Webhook 时发起设备授权。
  const update = Effect.fn("FeishuBaseConnection.update")(function* (action: Action) {
    const currentAuth = yield* readConnection("feishu_connection_status");
    const auth =
      action === "connect" && currentAuth.status === "needs_consent"
        ? yield* readConnection("feishu_request_consent")
        : action === "connect" && currentAuth.status === "disconnected"
          ? yield* readConnection("feishu_connect")
          : currentAuth;
    const { relayHookBaseUrl } = yield* readManagedOrigin;
    const allowed =
      ManagedPolicy.deniedBy(policy, "webhookTasks") === undefined &&
      ManagedLimits.allowsConnect(policy);
    if (
      action === "authorize_t3_connect" &&
      auth.status === "ready" &&
      allowed &&
      !relayHookBaseUrl &&
      hasCloudPublicConfig &&
      (!connectAuthorization || connectAuthorization.status === "failed")
    ) {
      connectAuthorization = { status: "starting" };
      yield* authorizeT3Connect().pipe(Effect.forkIn(scope));
    }
    const authorization = hasCloudPublicConfig
      ? connectAuthorization
      : { status: "unavailable" as const };
    return {
      ...auth,
      ...(allowed && !relayHookBaseUrl && authorization
        ? { connectAuthorization: authorization }
        : {}),
      ingress: !allowed ? "paused" : relayHookBaseUrl ? "managed" : "idle",
      error: auth.status === "ready" && !allowed ? "FEISHU_TUNNEL_BLOCKED" : auth.error,
    } satisfies FeishuBaseConnectionState;
  }, lock.withPermits(1));

  // 复用已经授权的 飞书连接器会话，只执行表单详情查询。
  const readForm = Effect.fn("FeishuBaseConnection.readForm")(function* (
    url: string,
  ): Effect.fn.Return<FeishuBaseFormResult> {
    const formLink = feishuBaseFormLink(url);
    if (!formLink) return { status: "unavailable", reason: "invalid_link" };
    const current = yield* getClient();
    if (!current) return { status: "unavailable", reason: "connector_unavailable" };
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

  return FeishuBaseConnection.of({ update, readForm });
});

export const layer = Layer.effect(FeishuBaseConnection, make);
