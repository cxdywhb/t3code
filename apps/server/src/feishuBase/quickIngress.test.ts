import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  feishuIngressHeaders,
  feishuIngressPath,
  QuickIngressRateLimitError,
  startQuickIngress,
} from "./quickIngress.ts";

const taskId = "scheduled-task:feishu-base:242e3523-8925-44c2-824d-f410d1dbb569";
const token = "sample-token-for-ingress";
const encodedPath = `/api/hooks/${encodeURIComponent(taskId)}/${token}`;

describe("Feishu Base public webhook path", () => {
  it("forwards a Feishu task's POST with the existing scheduler path and token", () => {
    expect(feishuIngressPath("POST", encodedPath)).toBe(encodedPath);
    expect(feishuIngressPath("POST", `/api/hooks/${taskId}/${token}`)).toBe(encodedPath);
    expect(feishuIngressPath("POST", `${encodedPath}?source=feishu`)).toBe(
      `${encodedPath}?source=feishu`,
    );
  });

  it("preserves signature and delivery headers without carrying proxy metadata", () => {
    expect(
      feishuIngressHeaders({
        host: "example.com",
        connection: "keep-alive, x-hop",
        "x-hop": "local",
        "content-length": "17",
        "x-hub-signature-256": "example-signature",
        "x-webhook-delivery": "example-delivery",
        "x-t3-relay-delivery-id": "untrusted",
        "x-forwarded-for": "192.0.2.1",
        cookie: "sample=value",
      }),
    ).toEqual({
      "content-type": "application/json",
      "content-length": "17",
      "x-hub-signature-256": "example-signature",
      "x-webhook-delivery": "example-delivery",
    });
  });

  it.each([
    ["GET", encodedPath],
    ["POST", "/ws"],
    ["POST", "/api/auth/websocket-ticket"],
    ["POST", encodedPath.replace("feishu-base%3A", "")],
    ["POST", `${encodedPath}/extra`],
    ["POST", `${encodedPath}?extra=1#fragment`],
  ])("blocks %s %s", (method, path) => {
    expect(feishuIngressPath(method, path)).toBeNull();
  });
});

it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "reports a Cloudflare provisioning rate limit",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-feishu-ingress-" });
      const executable = path.join(dir, "cloudflared");
      yield* fs.writeFileString(
        executable,
        "#!/bin/sh\nprintf '%s\\n' 'quick tunnel provisioning failed with status 429' >&2\nexit 1\n",
      );
      yield* fs.chmod(executable, 0o700);
      yield* Effect.promise(async () => {
        await expect(
          startQuickIngress(executable, 1, AbortSignal.timeout(3000)),
        ).rejects.toBeInstanceOf(QuickIngressRateLimitError);
      });
    }).pipe(Effect.provide(NodeServices.layer)),
);
