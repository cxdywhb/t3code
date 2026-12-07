// @effect-diagnostics-next-line nodeBuiltinImport:off -- The tunnel needs process and HTTP stream lifecycle events.
import * as NodeChildProcess from "node:child_process";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Proxy the original request bytes to the existing webhook route.
import * as NodeHttp from "node:http";
import { FEISHU_BASE_TASK_ID_PREFIX } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

const PUBLIC_HOST = /https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/;
const RATE_LIMIT = /quick tunnel provisioning failed with status 429\b/i;
const WEBHOOK_PATH = /^\/api\/hooks\/([^/?#]+)\/([A-Za-z0-9_-]{16,128})(\?[^#\s]*)?$/;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const DROPPED_HEADERS = new Set([
  "host",
  "connection",
  "keep-alive",
  "transfer-encoding",
  "te",
  "trailer",
  "upgrade",
  "expect",
  "cookie",
  "forwarded",
  "x-real-ip",
  "traceparent",
  "tracestate",
  "b3",
]);
const DROPPED_HEADER_PREFIXES = ["proxy-", "cf-", "x-forwarded-", "x-b3-", "x-t3-relay-"];

// 公网进程只能转发飞书任务的 POST。令牌仍由原有的任务 Webhook 校验。
export function feishuIngressPath(method: string | undefined, raw: string | undefined) {
  const match = method === "POST" && raw ? WEBHOOK_PATH.exec(raw) : null;
  if (!match) return null;
  const id = match[1]!.replace(/%3a/gi, ":");
  return id.startsWith(FEISHU_BASE_TASK_ID_PREFIX) &&
    UUID.test(id.slice(FEISHU_BASE_TASK_ID_PREFIX.length))
    ? `/api/hooks/${encodeURIComponent(id)}/${match[2]}${match[3] ?? ""}`
    : null;
}

// 保留签名及筛选需要的请求头，隔离逐跳头和可信代理元数据。
export function feishuIngressHeaders(headers: NodeHttp.IncomingHttpHeaders) {
  const connectionHeaders = new Set(headers.connection?.toLowerCase().split(/\s*,\s*/));
  return {
    "content-type": "application/json",
    ...Object.fromEntries(
      Object.entries(headers).filter(
        ([name]) =>
          !DROPPED_HEADERS.has(name) &&
          !connectionHeaders.has(name) &&
          !DROPPED_HEADER_PREFIXES.some((prefix) => name.startsWith(prefix)),
      ),
    ),
  };
}

export interface QuickIngress {
  readonly origin: string;
  readonly isRunning: () => boolean;
  readonly close: () => void;
}

export class QuickIngressRateLimitError extends Schema.TaggedError<QuickIngressRateLimitError>()(
  "QuickIngressRateLimitError",
  { message: Schema.String },
) {}

// 网关与隧道共用生命周期，避免只停掉其中一端后留下监听端口。
export async function startQuickIngress(
  executable: string,
  port: number,
  signal: AbortSignal,
): Promise<QuickIngress> {
  const gateway = NodeHttp.createServer({ requestTimeout: 30_000 }, (incoming, response) => {
    const path = feishuIngressPath(incoming.method, incoming.url);
    if (path === null) {
      response.writeHead(404).end();
      return;
    }
    const upstream = NodeHttp.request(
      {
        hostname: "127.0.0.1",
        port,
        path,
        method: "POST",
        headers: feishuIngressHeaders(incoming.headers),
      },
      (result) => {
        response.writeHead(result.statusCode ?? 502, {
          "content-type": result.headers["content-type"] ?? "application/json",
          ...(result.headers["x-t3-hook-outcome"] === undefined
            ? {}
            : { "x-t3-hook-outcome": result.headers["x-t3-hook-outcome"] }),
        });
        result.pipe(response);
      },
    );
    upstream.on("error", () => {
      if (response.headersSent) response.destroy();
      else response.writeHead(502).end();
    });
    upstream.setTimeout(30_000, () => upstream.destroy());
    response.on("close", () => upstream.destroy());
    incoming.pipe(upstream);
  });

  const address = await new Promise<number>((resolve, reject) => {
    gateway.once("error", reject);
    gateway.listen(0, "127.0.0.1", () => {
      const bound = gateway.address();
      if (!bound || typeof bound === "string") reject(new Error("Webhook gateway has no port."));
      else resolve(bound.port);
    });
  });
  const child = NodeChildProcess.spawn(
    executable,
    ["tunnel", "--no-autoupdate", "--protocol", "http2", "--url", `http://127.0.0.1:${address}`],
    {
      stdio: ["ignore", "ignore", "pipe"],
      windowsHide: true,
    },
  );
  const close = () => {
    gateway.close();
    gateway.closeAllConnections();
    child.kill();
  };
  try {
    const origin = await new Promise<string>((resolve, reject) => {
      let pending = "";
      let origin: string | undefined;
      let registered = false;
      const cancel = () => finish(new Error("Webhook tunnel setup was cancelled."));
      const finish = (error?: Error) => {
        signal.removeEventListener("abort", cancel);
        child.stderr.off("data", onData);
        if (error) reject(error);
        else if (origin) resolve(origin);
      };
      const onData = (chunk: Buffer) => {
        pending = (pending + chunk.toString()).slice(-8192);
        if (RATE_LIMIT.test(pending)) {
          finish(
            new QuickIngressRateLimitError({
              message: "Cloudflare rejected tunnel creation with HTTP 429.",
            }),
          );
          return;
        }
        origin ??= PUBLIC_HOST.exec(pending)?.[0];
        registered ||= pending.includes("Registered tunnel connection");
        if (origin && registered) finish();
      };
      signal.addEventListener("abort", cancel, { once: true });
      child.once("error", () => {
        close();
        finish(new Error("Cloudflared could not start."));
      });
      child.once("exit", () => {
        close();
        finish(new Error("Cloudflared stopped before the webhook tunnel was ready."));
      });
      child.stderr.on("data", onData);
      if (signal.aborted) cancel();
    });
    child.stderr.resume();
    return { origin, isRunning: () => !child.killed && child.exitCode === null, close };
  } catch (error) {
    close();
    throw error;
  }
}
