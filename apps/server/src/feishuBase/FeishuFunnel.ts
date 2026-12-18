// oxlint-disable effecttsgo/node-builtin-import -- 通过 Node HTTP 流按原始字节转发签名请求并管理 Funnel 进程。
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import {
  FEISHU_BASE_TASK_ID_PREFIX,
  WEBHOOK_MAX_BODY_BYTES,
  WEBHOOK_TOKEN_BYTES,
  type FeishuBaseConnectionState,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Semaphore from "effect/Semaphore";

import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ManagedLimits from "../policy/managedLimits.ts";
import { ServerConfig } from "../config.ts";

type Status = NonNullable<FeishuBaseConnectionState["funnel"]>;
type Action = "status" | "enable_funnel" | "disable_funnel";
const tokenLength = Math.ceil((WEBHOOK_TOKEN_BYTES * 8) / 6);
const hook = new RegExp(
  `^/api/hooks/${encodeURIComponent(FEISHU_BASE_TASK_ID_PREFIX).replaceAll("%3A", "(?:%3A|:)")}[a-zA-Z0-9_-]+/[a-zA-Z0-9_-]{${tokenLength}}$`,
  "i",
);

// 只转发飞书任务，保留原始字节供已有 Webhook 路由验签。目标主机始终由本机监听地址决定。
export function createFeishuIngress(origin: string) {
  return NodeHttp.createServer({ requestTimeout: 15000 }, (req, res) => {
    const path = req.url?.split("?")[0];
    if (req.method !== "POST" || !path || !hook.test(path)) {
      res.writeHead(404).end();
      return;
    }
    if (Number(req.headers["content-length"]) > WEBHOOK_MAX_BODY_BYTES) {
      res.writeHead(413).end();
      return;
    }
    const headers = { ...req.headers };
    for (const name of Object.keys(headers)) {
      if (
        [
          "host",
          "cookie",
          "connection",
          "upgrade",
          "transfer-encoding",
          "forwarded",
          "expect",
        ].includes(name) ||
        name.startsWith("x-forwarded-") ||
        name.startsWith("x-t3-relay-")
      )
        delete headers[name];
    }
    const upstream = NodeHttp.request(
      origin,
      { method: "POST", path: req.url, headers, timeout: 30000 },
      (response) => {
        res.writeHead(response.statusCode ?? 502, {
          "content-type": "application/json",
          ...(response.headers["retry-after"]
            ? { "retry-after": response.headers["retry-after"] }
            : {}),
        });
        response.on("error", () => res.destroy()).pipe(res);
      },
    );
    upstream.on("timeout", () => upstream.destroy());
    upstream.on("error", () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    res.on("close", () => upstream.destroy());
    req.on("error", () => upstream.destroy());
    req.on("aborted", () => upstream.destroy());
    req.pipe(upstream);
  });
}

// 优先使用已安装的 macOS 客户端，其他平台沿用系统 PATH。
function executable(platform: NodeJS.Platform) {
  const mac = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
  return platform === "darwin" && NodeFS.existsSync(mac) ? mac : "tailscale";
}

// macOS 桌面进程没有终端，Tailscale 可能误启动图形界面。只为子进程指定命令行模式。
export function tailscaleEnvironment(platform: NodeJS.Platform, env: NodeJS.ProcessEnv) {
  return platform === "darwin" ? { ...env, TAILSCALE_BE_CLI: "1" } : env;
}

// 将可执行文件的选择与通道生命周期分开，独立 CLI 可通过 PATH 解析。
export const makeFunnel = Effect.fnUntraced(function* (cli: string) {
  const platform = yield* HostProcess.Platform;
  const environment = yield* HostProcess.Environment;
  // 桌面端会在服务启动后更新 PATH，每次调用都从原环境读取最新值。
  const childEnv = () => tailscaleEnvironment(platform, environment);
  const config = yield* ServerConfig;
  const policy = yield* ManagedPolicy.ManagedPolicy;
  const allowed =
    ManagedPolicy.deniedBy(policy, "webhookTasks") === undefined &&
    ManagedLimits.allowsRemoteClients(policy);
  const marker = NodePath.join(config.stateDir, "feishu-funnel-enabled");
  const lock = yield* Semaphore.make(1);
  let target: string | undefined;
  let child: NodeChildProcess.ChildProcess | undefined;
  let server: NodeHttp.Server | undefined;
  const changes = yield* PubSub.sliding<void>(1);
  let base: string | null = null;
  function setBase(value: string | null) {
    if (base === value) return;
    base = value;
    PubSub.publishUnsafe(changes, undefined);
  }
  let approval: string | undefined;
  let status: Status = "available";
  let deadline: ReturnType<typeof setTimeout> | undefined;

  // 前台模式只持有本次进程的路由，退出时不清除用户配置的其他 Serve/Funnel 服务。
  function stop(next: Status) {
    clearTimeout(deadline);
    const running = child;
    child = undefined;
    running?.kill();
    server?.close();
    server?.closeAllConnections();
    server = undefined;
    setBase(null);
    approval = undefined;
    status = next;
  }
  yield* Effect.addFinalizer(() => Effect.sync(() => stop("available")));

  // 在 CLI 确认公网地址之前不发布 URL。首次启用可能需要管理员批准。
  async function start(origin: string) {
    const listener = createFeishuIngress(origin);
    server = listener;
    await new Promise<void>((resolve, reject) => {
      listener.once("error", reject);
      listener.listen(0, "127.0.0.1", resolve);
    });
    const address = listener.address();
    if (!address || typeof address === "string") throw new Error("Missing loopback port");
    status = "starting";
    const processHandle = NodeChildProcess.spawn(
      cli,
      ["funnel", "--https=8443", `http://127.0.0.1:${address.port}`],
      { env: childEnv(), stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
    );
    child = processHandle;
    const failed = () => {
      if (child === processHandle) stop("failed");
    };
    processHandle.once("error", failed);
    processHandle.once("exit", failed);
    // oxlint-disable-next-line effecttsgo/global-timers -- The CLI owns this timer until its exit or readiness event.
    deadline = setTimeout(failed, 120000);
    let output = "";
    const inspect = (chunk: Buffer) => {
      if (child !== processHandle || status !== "starting") return;
      output = (output + chunk.toString()).slice(-8192);
      approval = output.match(/https:\/\/login\.tailscale\.com\/[^\s]+(?=\s)/)?.[0];
      const url = output.match(
        /Available on the internet:\s+(https:\/\/[a-z0-9.-]+\.ts\.net:8443)(?=[/\s])/i,
      )?.[1];
      if (!url) return;
      clearTimeout(deadline);
      approval = undefined;
      try {
        NodeFS.writeFileSync(marker, "enabled\n", { mode: 0o600 });
      } catch {
        failed();
        return;
      }
      status = "active";
      setBase(url + "/api/hooks");
    };
    processHandle.stdout.on("data", inspect);
    processHandle.stderr.on("data", inspect);
  }

  // 先检查本机登录及端口占用，避免把已有私网服务公开。
  async function update(action: Action) {
    if (action === "disable_funnel") {
      stop("available");
      await NodeFSP.rm(marker, { force: true });
    } else if (allowed && target && !child) {
      const run = NodeUtil.promisify(NodeChildProcess.execFile);
      const options = () => ({
        env: childEnv(),
        timeout: 5000,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
      });
      // 未登录时部分版本以非零状态退出，但仍会返回可用的 JSON 状态。
      const info = await run(cli, ["status", "--json"], options()).catch((error: unknown) => {
        if (
          error instanceof Error &&
          "stdout" in error &&
          typeof error.stdout === "string" &&
          error.stdout.trim()
        )
          return { stdout: error.stdout };
        throw error;
      });
      const state = JSON.parse(info.stdout);
      if (state.BackendState !== "Running") status = "offline";
      else if (action === "enable_funnel" || status === "failed") {
        const routes = await run(cli, ["serve", "status", "--json"], options());
        if (/"(?:[^"]*:)?8443"\s*:/.test(routes.stdout)) throw new Error("Port in use");
        if (action === "enable_funnel") await start(target);
        else status = "available";
      } else status = "available";
    }
  }

  const refreshUnlocked = (action: Action) =>
    Effect.tryPromise({ try: () => update(action), catch: (cause) => ({ cause }) }).pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          const cause = error.cause;
          stop(
            cause instanceof Error && "code" in cause && cause.code === "ENOENT"
              ? "missing"
              : "failed",
          );
        }),
      ),
      Effect.map(() => ({
        ingress: !allowed ? ("paused" as const) : base ? ("managed" as const) : ("idle" as const),
        funnel: status,
        ...(approval ? { funnelApprovalUrl: approval } : {}),
      })),
    );
  return {
    changes,
    refresh: (action: Action) => refreshUnlocked(action).pipe(lock.withPermits(1)),
    baseUrl: () => base,
    // 只在服务激活后恢复用户明确启用过的入口，支持桌面端动态端口。
    activate: (origin: string) =>
      Effect.suspend(() => {
        target = origin;
        return allowed && NodeFS.existsSync(marker)
          ? refreshUnlocked("enable_funnel").pipe(Effect.asVoid)
          : Effect.void;
      }).pipe(lock.withPermits(1)),
  };
});
export class FeishuFunnel extends Context.Service<
  FeishuFunnel,
  Effect.Success<ReturnType<typeof makeFunnel>>
>()("t3/feishuBase/FeishuFunnel") {}
export const layer = Layer.effect(
  FeishuFunnel,
  Effect.flatMap(HostProcess.Platform, (platform) => makeFunnel(executable(platform))),
);
