// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch -- 使用回环 HTTP 服务验证真实请求体和请求头。
import * as NodeHttp from "node:http";
import { WEBHOOK_MAX_BODY_BYTES } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { createFeishuIngress, tailscaleEnvironment } from "./FeishuFunnel.ts";

// 使用真实的回环端口验证公网入口，避免依赖公网、账号或已有任务。
async function listen(server: NodeHttp.Server) {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing test port");
  return `http://127.0.0.1:${address.port}`;
}

it("forwards only Feishu POSTs and preserves the signed body without relay credentials", async () => {
  const received: Array<{
    path: string | undefined;
    body: string;
    headers: NodeHttp.IncomingHttpHeaders;
  }> = [];
  await using upstream = NodeHttp.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    received.push({ path: req.url, body: Buffer.concat(chunks).toString(), headers: req.headers });
    res.writeHead(202).end("{}");
  });
  await using ingress = createFeishuIngress(await listen(upstream));
  const host = await listen(ingress);
  const path = "/api/hooks/scheduled-task%3Afeishu-base%3Aexample/" + "a".repeat(43);
  for (const suffix of [
    "/",
    "/ws",
    "/api/auth/session",
    path.replace("feishu-base", "other"),
    path + "/extra",
  ]) {
    expect((await fetch(host + suffix, { method: "POST" })).status).toBe(404);
  }
  expect((await fetch(host + path)).status).toBe(404);
  const body = '{ "record_id": "recExample" }';
  const oversized = await fetch(host + path, {
    method: "POST",
    body: new Uint8Array(WEBHOOK_MAX_BODY_BYTES + 1),
  });
  expect(oversized.status).toBe(413);
  const result = await fetch(host + path + "?event=1", {
    method: "POST",
    body,
    headers: { "x-signature": "sample", cookie: "private", "x-t3-relay-delivery-id": "ignored" },
  });
  expect(result.status).toBe(202);
  expect(received).toHaveLength(1);
  expect(received[0]).toMatchObject({
    path: path + "?event=1",
    body,
    headers: { "x-signature": "sample" },
  });
  const decoded = await fetch(host + decodeURIComponent(path), { method: "POST", body });
  expect(decoded.status).toBe(202);
  expect(received[1]?.body).toBe(body);
  expect(received[0]?.headers.cookie).toBeUndefined();
  expect(received[0]?.headers["x-t3-relay-delivery-id"]).toBeUndefined();
});

it("forces Tailscale CLI mode only for macOS child processes", () => {
  const env = { PATH: "/usr/bin", TAILSCALE_BE_CLI: "0" };
  expect(tailscaleEnvironment("darwin", env)).toEqual({ PATH: "/usr/bin", TAILSCALE_BE_CLI: "1" });
  expect(env.TAILSCALE_BE_CLI).toBe("0");
  expect(tailscaleEnvironment("linux", env)).toBe(env);
  expect(tailscaleEnvironment("win32", env)).toBe(env);
});
