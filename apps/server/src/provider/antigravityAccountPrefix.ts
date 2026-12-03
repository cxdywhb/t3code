import { resolveNodeExecutable } from "@t3tools/shared/nodeRuntime";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { PtyAdapter } from "@t3tools/shared/PtyAdapter";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as NodePtyAdapter from "../terminal/NodePtyAdapter.ts";

const encodeSettings = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const ready = "T3_AGY_ACCOUNT_READY";
// The official statusLine callback receives the signed-in email. Only its prefix leaves the callback.
const callbackSource = `const fs = require("node:fs");
const path = require("node:path");
const { email } = JSON.parse(fs.readFileSync(0, "utf8"));
const prefix = typeof email === "string" && /^([^@\\s\\p{C}]{1,64})@[^@\\s]+$/u.exec(email)?.[1];
if (prefix) {
  fs.writeFileSync(path.join(__dirname, "prefix"), prefix, { mode: 0o600 });
  process.stdout.write("${ready}");
}
`;

export const readAntigravityAccountPrefix = Effect.fn("readAntigravityAccountPrefix")(
  function* (executable: string, env: NodeJS.ProcessEnv) {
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
    const prefix = yield* fs.readFileString(path.join(directory, "prefix"));
    return /^[^@\s\p{C}]{1,64}$/u.test(prefix) ? prefix : undefined;
  },
  Effect.scoped,
  Effect.provide(NodePtyAdapter.layer),
  Effect.timeout("8 seconds"),
  Effect.catch(() => Effect.undefined),
  Effect.catchDefect(() => Effect.undefined),
);
