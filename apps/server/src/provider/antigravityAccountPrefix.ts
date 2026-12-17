import { resolveNodeExecutable } from "@t3tools/shared/nodeRuntime";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { PtyAdapter } from "@t3tools/shared/PtyAdapter";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as NodePtyAdapter from "../terminal/NodePtyAdapter.ts";

const encodeSettings = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const ready = "T3_AGY_ACCOUNT_READY";
const fingerprintScope = "antigravity:usage:";
const accountEmail = /^([^@\s\p{C}]{1,64})@[^@\s]+$/u;
// 状态栏回调不传出完整邮箱。只比较前缀会把不同域名的同名账号合并。
const callbackSource = `const fs = require("node:fs");
const path = require("node:path");
const { email } = JSON.parse(fs.readFileSync(0, "utf8"));
const prefix = typeof email === "string" && ${accountEmail}.exec(email)?.[1];
if (prefix) {
  const fingerprint = require("node:crypto").createHash("sha256")
    .update("${fingerprintScope}" + email.toLowerCase()).digest("hex");
  fs.writeFileSync(path.join(__dirname, "prefix"), fingerprint + "\\n" + prefix, { mode: 0o600 });
  process.stdout.write("${ready}");
}
`;

export const readAntigravityAccountLabel = Effect.fn("readAntigravityAccountLabel")(
  function* (executable: string, env: NodeJS.ProcessEnv, email: string | undefined) {
    if (email) {
      const accountEmailPrefix = accountEmail.exec(email)?.[1];
      if (!accountEmailPrefix) return undefined;
      const digest = yield* Digest.Digest;
      const identity = new TextEncoder().encode(fingerprintScope + email.toLowerCase());
      return {
        accountEmailPrefix,
        credentialFingerprint: Hex.encode(yield* digest.digest(Digest.sha256, identity)),
      };
    }
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const platform = yield* HostProcess.Platform;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-status-" });
    const script = path.join(directory, "status.cjs");
    yield* fs.writeFileString(script, callbackSource, { mode: 0o600 });
    const node = yield* resolveNodeExecutable("Antigravity", env);
    const command =
      platform === "win32"
        ? '"%T3_AGY_NODE%" "%T3_AGY_SCRIPT%"'
        : '"$T3_AGY_NODE" "$T3_AGY_SCRIPT"';
    const adapter = yield* PtyAdapter;
    const terminal = yield* Effect.acquireRelease(
      adapter.spawn({
        shell: executable,
        args: [
          "--settings",
          encodeSettings({ statusLine: { type: "command", enabled: true, command } }),
        ],
        cwd: directory,
        cols: 120,
        rows: 30,
        env: { ...env, T3_AGY_NODE: node, T3_AGY_SCRIPT: script, ELECTRON_RUN_AS_NODE: "1" },
      }),
      (owned) => Effect.sync(() => owned.kill("SIGKILL")).pipe(Effect.ignoreCause),
    );
    yield* Effect.callback<void>((resume) => {
      let tail = "";
      const stopData = terminal.onData((chunk) => {
        const text = tail + chunk;
        if (text.includes(ready)) resume(Effect.void);
        tail = text.slice(1 - ready.length);
      });
      const stopExit = terminal.onExit(() => resume(Effect.void));
      return Effect.sync(() => {
        stopData();
        stopExit();
      });
    });
    const label = yield* fs.readFileString(path.join(directory, "prefix"));
    const match = /^([a-f0-9]{64})\n([^@\s\p{C}]{1,64})$/u.exec(label);
    return match ? { credentialFingerprint: match[1]!, accountEmailPrefix: match[2]! } : undefined;
  },
  Effect.scoped,
  Effect.provide(NodePtyAdapter.layer),
  Effect.timeout("8 seconds"),
  Effect.catch(() => Effect.undefined),
  Effect.catchDefect(() => Effect.undefined),
);
