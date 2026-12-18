// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch -- 使用回环 HTTP 服务验证真实请求体和请求头。
import * as NodeHttp from "node:http";
import { WEBHOOK_MAX_BODY_BYTES } from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { ServerConfig } from "../config.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { makeApplyDesktopShellEnvironmentSnapshot } from "../resourceTelemetry/DesktopTelemetryReceiver.ts";
import { it } from "@effect/vitest";
import { expect } from "vite-plus/test";
import { createFeishuIngress, makeFunnel, tailscaleEnvironment } from "./FeishuFunnel.ts";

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

it.effect("finds the CLI after desktop shell discovery without restarting Funnel", (ctx) =>
  Effect.gen(function* () {
    if ((yield* HostProcess.Platform) === "win32") return ctx.skip("Requires a POSIX executable.");
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    const cli = dir + "/tailscale";
    yield* fs.writeFileString(
      cli,
      `#!/bin/sh
[ "$TAILSCALE_BE_CLI" = 1 ] || exit 1
[ "$*" = "status --json" ] || exit 2
echo '{"BackendState":"Running"}'
`,
    );
    yield* fs.chmod(cli, 0o700);
    const env: NodeJS.ProcessEnv = { PATH: dir + "/empty" };
    const funnel = yield* makeFunnel("tailscale").pipe(
      Effect.provideService(HostProcess.Environment, env),
      Effect.provideService(HostProcess.Platform, "darwin"),
    );
    yield* funnel.activate("http://127.0.0.1:1");
    expect((yield* funnel.refresh("status")).funnel).toBe("missing");
    const applySnapshot = makeApplyDesktopShellEnvironmentSnapshot(env, "darwin");
    yield* applySnapshot({
      version: 1,
      type: "shellEnvironment",
      platform: "darwin",
      discovered: true,
      environment: { PATH: dir },
    });
    expect((yield* funnel.refresh("status")).funnel).toBe("available");
    expect(env.TAILSCALE_BE_CLI).toBeUndefined();
  }).pipe(
    Effect.provide(
      Layer.merge(
        ServerConfig.layerTest("/", { prefix: "funnel-path-" }),
        ManagedPolicy.layerTest(),
      ).pipe(Layer.provideMerge(NodeServices.layer)),
    ),
  ),
);
