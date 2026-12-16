import * as NodeCrypto from "node:crypto";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeVM from "node:vm";

import { windowsSystem32Path } from "@t3tools/shared/windowsSystem";

import { assert, it } from "vite-plus/test";

import { tryAcquireDevSupervisor } from "./electron-launcher.mjs";

it("permits only one dev supervisor per checkout and releases ownership on close", () => {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-supervisor-"));
  try {
    const first = tryAcquireDevSupervisor(directory);
    assert.exists(first);
    try {
      assert.isUndefined(tryAcquireDevSupervisor(directory));
    } finally {
      first.close();
    }
    const next = tryAcquireDevSupervisor(directory);
    assert.exists(next);
    next.close();
  } finally {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
});

// Supply inert imports so the real startup runs without launching Electron or signalling processes.
async function runDevElectronStartup({
  desktopDir = "/repo/apps/desktop",
  spawnSync,
  spawn,
  ...context
}) {
  const source = NodeFS.readFileSync(new URL("./dev-electron.mjs", import.meta.url), "utf8");
  await NodeVM.runInNewContext(
    `(async () => { ${source.replace(/^import\s[\s\S]*?;\n/gm, "")} })()`,
    {
      NodeChildProcess: {
        execFileSync: () => undefined,
        spawnSync: spawnSync ?? (() => undefined),
        spawn: spawn ?? (() => new NodeEvents.EventEmitter()),
      },
      NodeCrypto,
      NodeFS: { readFileSync: () => "", watch: () => ({ close: () => undefined }) },
      NodeOS: { platform: () => "linux" },
      NodePath,
      windowsSystem32Path,
      desktopDir,
      resolveDevProtocolClient: () => null,
      resolveElectronLaunchCommand: (args) => ({ electronPath: "electron", args }),
      tryAcquireDevSupervisor: () => ({ close: () => undefined }),
      waitForResources: async () => undefined,
      URL,
      ...makeFakeClock(),
      process: {
        env: { VITE_DEV_SERVER_URL: "http://localhost:1234" },
        execPath: "node",
        ppid: 1,
        once: () => undefined,
      },
      ...context,
    },
  );
}

function makeFakeClock() {
  let now = 0;
  let timers = [];
  const schedule = (callback, delay, repeat) => {
    const timer = { callback, due: now + (delay ?? 0), repeat: repeat ? (delay ?? 0) : null };
    timer.handle = { unref: () => timer.handle, ref: () => timer.handle };
    timers.push(timer);
    return timer.handle;
  };
  const clear = (handle) => {
    timers = timers.filter((timer) => timer.handle !== handle);
  };
  const flushMicrotasks = async () => {
    for (let index = 0; index < 50; index += 1) await Promise.resolve();
  };
  return {
    setTimeout: (callback, delay) => schedule(callback, delay, false),
    setInterval: (callback, delay) => schedule(callback, delay, true),
    clearTimeout: clear,
    clearInterval: clear,
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        await flushMicrotasks();
        const next = timers
          .filter((timer) => timer.due <= end)
          .toSorted((a, b) => a.due - b.due)[0];
        if (!next) break;
        now = next.due;
        if (next.repeat === null) clear(next.handle);
        else next.due = now + Math.max(next.repeat, 1);
        next.callback();
      }
      now = end;
      await flushMicrotasks();
    },
  };
}

it.each([
  ["linux", false],
  ["win32", false],
  ["win32", true],
])(
  "releases the dev supervisor and stops its pack watcher after a startup timeout on %s (tree kill fails: %s)",
  async (platform, treeKillFails) => {
    const clock = makeFakeClock();
    const signals = [];
    const treeKills = [];
    const exitCodes = [];
    let released = false;
    const pack = new NodeEvents.EventEmitter();
    pack.pid = 5151;
    pack.kill = (signal) => {
      signals.push(signal);
      pack.emit("exit", null, signal);
    };
    const startup = runDevElectronStartup({
      ...clock,
      spawn: () => pack,
      spawnSync: (command, args) => {
        treeKills.push({ command, args: [...args] });
        if (platform === "win32" && !treeKillFails) pack.emit("exit", null, "SIGTERM");
        return { status: treeKillFails ? 1 : 0 };
      },
      NodeOS: { platform: () => platform },
      NodeModule: {
        createRequire: () => ({ resolve: () => "/repo/node_modules/vite-plus/package.json" }),
      },
      tryAcquireDevSupervisor: () => ({
        close: () => {
          released = true;
        },
      }),
      waitForResources: async () => {
        throw new Error("Timed out waiting for desktop dev resources");
      },
      console: { error: () => undefined },
      process: {
        env: { VITE_DEV_SERVER_URL: "http://localhost:1234", T3CODE_DESKTOP_DEV: "1" },
        execPath: "node",
        pid: 4242,
        ppid: 1,
        once: () => undefined,
        exit: (code) => exitCodes.push(code),
      },
    }).catch(() => undefined);
    await clock.advance(5_000);
    await startup;

    assert.deepEqual(
      treeKills[0],
      platform === "win32"
        ? { command: windowsSystem32Path({}, "taskkill.exe"), args: ["/PID", "5151", "/T", "/F"] }
        : { command: "pkill", args: ["-TERM", "-P", "5151"] },
    );
    assert.deepEqual(signals, platform === "win32" && !treeKillFails ? [] : ["SIGTERM"]);
    assert.deepEqual(exitCodes, [1]);
    assert.isTrue(released);
  },
);

it("does not signal other development apps when starting", async () => {
  const signals = [];
  await runDevElectronStartup({
    spawnSync: (command, args) => signals.push({ command, args }),
  });
  assert.isEmpty(signals);
});

it("waits for a new build if Electron exits unexpectedly", async () => {
  const clock = makeFakeClock();
  const apps = [];
  const onChange = new Map();
  await runDevElectronStartup({
    ...clock,
    spawn: () => {
      const app = new NodeEvents.EventEmitter();
      apps.push(app);
      return app;
    },
    NodeFS: {
      readFileSync: () => "",
      watch(directory, _options, listener) {
        onChange.set(directory, listener);
        return { close: () => undefined };
      },
    },
    console: { error: () => undefined },
  });

  apps[0].emit("exit", 1, null);
  await clock.advance(5_000);

  assert.lengthOf(apps, 1);
  onChange.get(NodePath.join("/repo/apps/desktop", "dist-electron"))("change", "main.cjs");
  await clock.advance(5_000);
  assert.lengthOf(apps, 2);
});

it("restarts Electron only when the built files change", async () => {
  const clock = makeFakeClock();
  const onChange = new Map();
  const apps = [];
  let main = "original";
  await runDevElectronStartup({
    ...clock,
    spawn: () => {
      const app = new NodeEvents.EventEmitter();
      app.kill = () => app.emit("exit", 0, null);
      apps.push(app);
      return app;
    },
    NodeFS: {
      readFileSync: (file) => (file.endsWith("main.cjs") ? main : file),
      watch(directory, _options, listener) {
        onChange.set(directory, listener);
        return { close: () => undefined };
      },
    },
  });
  const notifyMain = () =>
    onChange.get(NodePath.join("/repo/apps/desktop", "dist-electron"))("change", "main.cjs");

  notifyMain();
  await clock.advance(5_000);
  assert.lengthOf(apps, 1, "rewriting identical output stopped the running app");

  main = "updated";
  notifyMain();
  await clock.advance(5_000);
  assert.lengthOf(apps, 2, "a changed output did not reload the app");

  apps[1].emit("exit", 75, null);
  await clock.advance(5_000);
  assert.lengthOf(apps, 3, "an explicit relaunch did not restart the current build");
});
