import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { windowsSystem32Path } from "@t3tools/shared/windowsSystem";

import {
  desktopDir,
  resolveDevProtocolClient,
  resolveElectronLaunchCommand,
  tryAcquireDevSupervisor,
} from "./electron-launcher.mjs";
import { waitForResources } from "./wait-for-resources.mjs";

const devServerUrl = process.env.VITE_DEV_SERVER_URL?.trim();
if (!devServerUrl) {
  throw new Error("VITE_DEV_SERVER_URL is required for desktop development.");
}

const devServer = new URL(devServerUrl);
const port = Number.parseInt(devServer.port, 10);
if (!Number.isInteger(port) || port <= 0) {
  throw new Error(`VITE_DEV_SERVER_URL must include an explicit port: ${devServerUrl}`);
}

const requiredFiles = [
  "dist-electron/main.cjs",
  "dist-electron/electron/WindowsForegroundFocusWorker.cjs",
  "dist-electron/preload.cjs",
  "dist-electron/snapShot/GlobalShiftShortcutWorker.cjs",
  "dist-electron/snapShot/RegionSnapShotWorker.cjs",
  "dist-electron/snapShot/SnapShotAccessibilityWorker.cjs",
  "../server/dist/bin.mjs",
];
const watchedDirectories = [
  { directory: "dist-electron", files: new Set(["main.cjs", "preload.cjs"]) },
  {
    directory: "dist-electron/electron",
    files: new Set(["WindowsForegroundFocusWorker.cjs"]),
  },
  {
    directory: "dist-electron/snapShot",
    files: new Set([
      "GlobalShiftShortcutWorker.cjs",
      "RegionSnapShotWorker.cjs",
      "SnapShotAccessibilityWorker.cjs",
    ]),
  },
  { directory: "../server/dist", files: new Set(["bin.mjs"]) },
];
const forcedShutdownTimeoutMs = 1_500;
const restartDebounceMs = 120;
const devRelaunchExitCode = 75;
const childTreeGracePeriodMs = 1_200;
const remoteDebuggingPort = process.env.T3CODE_DESKTOP_REMOTE_DEBUGGING_PORT?.trim();
// oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone dev script has no Effect runtime.
const hostPlatform = NodeOS.platform();
const parentPid = process.ppid;
const parentWatchIntervalMs = 1_000;
const watchBuild = process.env.T3CODE_DESKTOP_DEV === "1";

const owner = tryAcquireDevSupervisor();
if (!owner) {
  console.log("[dev-electron] A development launcher is already running in this checkout.");
  process.exit(0);
}

NodeChildProcess.execFileSync(
  process.execPath,
  [NodePath.join(desktopDir, "scripts/build-browser-secret.mjs")],
  { stdio: "inherit" },
);
NodeChildProcess.execFileSync(
  process.execPath,
  [NodePath.join(desktopDir, "scripts/build-apple-speech.mjs")],
  { stdio: "inherit" },
);

const childEnv = { ...process.env };
delete childEnv.ELECTRON_RUN_AS_NODE;
const devProtocolClient = resolveDevProtocolClient();
if (devProtocolClient) {
  childEnv.T3CODE_DESKTOP_APP_USER_MODEL_ID = devProtocolClient.appBundleId;
  childEnv.T3CODE_DESKTOP_PROTOCOL_REGISTRATION_MANAGED = "1";
}

let shuttingDown = false;
let restartTimer = null;
let currentApp = null;
let appBundleDigest = null;
let restartQueue = Promise.resolve();
const watchers = [];
let pack = null;

function readBundleDigest() {
  const hash = NodeCrypto.createHash("sha256");
  try {
    for (const file of requiredFiles) {
      hash.update(
        NodeCrypto.createHash("sha256")
          .update(NodeFS.readFileSync(NodePath.join(desktopDir, file)))
          .digest(),
      );
    }
  } catch (cause) {
    if (cause?.code === "ENOENT") return null;
    throw cause;
  }
  return hash.digest("hex");
}

function killChildTreeByPid(pid, signal) {
  if (typeof pid !== "number") return false;
  if (hostPlatform === "win32") {
    return (
      NodeChildProcess.spawnSync(
        windowsSystem32Path(process.env, "taskkill.exe"),
        ["/PID", String(pid), "/T", "/F"],
        { stdio: "ignore", windowsHide: true, timeout: forcedShutdownTimeoutMs },
      ).status === 0
    );
  }

  NodeChildProcess.spawnSync("pkill", [`-${signal}`, "-P", String(pid)], { stdio: "ignore" });
  // pkill with a parent PID signals its children only.
  return false;
}

function startApp(bundleDigest) {
  if (shuttingDown || currentApp !== null) {
    return;
  }

  const electronArgs = remoteDebuggingPort
    ? [`--remote-debugging-port=${remoteDebuggingPort}`]
    : [];
  const launchArgs = devProtocolClient
    ? electronArgs
    : [...electronArgs, `--t3code-dev-root=${desktopDir}`, "dist-electron/main.cjs"];
  const electronCommand = resolveElectronLaunchCommand(launchArgs);
  const app = NodeChildProcess.spawn(electronCommand.electronPath, electronCommand.args, {
    cwd: desktopDir,
    env: childEnv,
    stdio: "inherit",
  });

  currentApp = app;
  appBundleDigest = bundleDigest;

  app.once("error", (error) => {
    if (currentApp !== app) return;
    currentApp = null;
    console.error("[dev-electron] Could not start Electron. Waiting for a rebuild.", error);
  });

  app.once("exit", (code, signal) => {
    if (currentApp !== app) return;
    currentApp = null;
    // Only a deliberate relaunch may restart the same build. Crashes wait for the watcher.
    if (code === devRelaunchExitCode) {
      scheduleRestart();
      return;
    }
    if (signal !== null || code !== 0) {
      console.error(`[dev-electron] Electron exited (${signal ?? code}). Waiting for a rebuild.`);
    }
  });
}

async function stopApp() {
  const app = currentApp;
  currentApp = null;
  await stopChild(app);
}

async function stopChild(app) {
  if (app?.pid === undefined || app.exitCode != null || app.signalCode != null) return;

  await new Promise((resolve) => {
    let settled = false;

    const finish = () => {
      if (settled) {
        return;
      }

      settled = true;
      resolve();
    };

    app.once("exit", finish);
    if (!killChildTreeByPid(app.pid, "TERM")) app.kill("SIGTERM");

    setTimeout(() => {
      if (settled) {
        return;
      }

      if (!killChildTreeByPid(app.pid, "KILL")) app.kill("SIGKILL");
      finish();
    }, forcedShutdownTimeoutMs).unref();
  });
}

function scheduleRestart() {
  if (shuttingDown) {
    return;
  }

  if (restartTimer) {
    clearTimeout(restartTimer);
  }

  restartTimer = setTimeout(() => {
    restartTimer = null;
    restartQueue = restartQueue
      .catch(() => undefined)
      .then(async () => {
        const digest = readBundleDigest();
        if (digest === null || (currentApp !== null && digest === appBundleDigest)) return;
        await stopApp();
        if (!shuttingDown) {
          startApp(digest);
        }
      });
  }, restartDebounceMs);
}

function startWatchers() {
  for (const { directory, files } of watchedDirectories) {
    const watcher = NodeFS.watch(
      NodePath.join(desktopDir, directory),
      { persistent: true },
      (_eventType, filename) => {
        if (typeof filename !== "string" || !files.has(filename)) {
          return;
        }

        scheduleRestart();
      },
    );

    watchers.push(watcher);
  }
}

function killChildTree(signal) {
  if (hostPlatform === "win32") {
    return;
  }

  NodeChildProcess.spawnSync("pkill", [`-${signal}`, "-P", String(process.pid)], {
    stdio: "ignore",
  });
}

async function shutdown(exitCode) {
  if (shuttingDown) return;
  shuttingDown = true;

  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = null;
  }

  for (const watcher of watchers) {
    watcher.close();
  }

  await Promise.all([stopApp(), stopChild(pack)]);
  killChildTree("TERM");
  await new Promise((resolve) => {
    setTimeout(resolve, childTreeGracePeriodMs);
  });
  killChildTree("KILL");

  owner.close();
  process.exit(exitCode);
}

process.once("SIGINT", () => {
  void shutdown(130);
});
process.once("SIGTERM", () => {
  void shutdown(143);
});
process.once("SIGHUP", () => {
  void shutdown(129);
});
// A parent killed without forwarding a signal leaves us reparented (to a subreaper on Linux, not
// necessarily PID 1), and nothing else would ever stop the restart loop. This only notices the
// death of our direct parent, so vite.config.ts launches us without a shell in between. Windows
// never reparents, and reading process.ppid there snapshots the process table.
if (hostPlatform !== "win32") {
  setInterval(() => {
    if (process.ppid !== parentPid) {
      void shutdown(129);
    }
  }, parentWatchIntervalMs).unref();
}

try {
  let updatedAfter;
  if (watchBuild) {
    NodeChildProcess.execFileSync(
      process.execPath,
      [NodePath.join(desktopDir, "scripts/build-preview-annotation-css.mjs")],
      { stdio: "inherit" },
    );
    const require = NodeModule.createRequire(NodePath.join(desktopDir, "package.json"));
    const vp = NodePath.join(
      NodePath.dirname(require.resolve("vite-plus/package.json")),
      "bin",
      "vp",
    );
    const startedAt = Date.now();
    updatedAfter = new Map(
      requiredFiles
        .filter((file) => file.startsWith("dist-electron/"))
        .map((file) => [file, startedAt]),
    );
    pack = NodeChildProcess.spawn(process.execPath, [vp, "pack", "--watch", "--no-clean"], {
      cwd: desktopDir,
      env: childEnv,
      stdio: "inherit",
    });
    pack.once("error", (error) => {
      console.error("[dev-electron] Could not start the bundle watcher.", error);
      void shutdown(1);
    });
    pack.once("exit", (code) => void shutdown(code ?? 1));
  }

  await waitForResources({
    baseDir: desktopDir,
    files: requiredFiles,
    updatedAfter,
    tcpHost: devServer.hostname,
    tcpPort: port,
  });

  if (!shuttingDown) {
    startWatchers();
    const digest = readBundleDigest();
    if (digest !== null) startApp(digest);
  }
} catch (error) {
  console.error("[dev-electron] Could not start desktop development.", error);
  await shutdown(1);
}
