// oxlint-disable effecttsgo/node-builtin-import -- 飞书 CLI 需要通过标准输入接收凭据。
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import type { FeishuBaseConnectionState, FeishuBaseFormResult } from "@t3tools/contracts";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { readFeishuFormDetail } from "./formDetail.ts";

type Auth = Pick<FeishuBaseConnectionState, "status" | "authorizationUrl" | "error" | "appName">;
const decodeProfiles = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({
      name: Schema.String,
      active: Schema.optionalKey(Schema.Boolean),
      appId: Schema.String,
    }),
  ),
);

const run = NodeUtil.promisify(NodeChildProcess.execFile);
const identity = Schema.Struct({
  available: Schema.Boolean,
  verified: Schema.optionalKey(Schema.Boolean),
  appName: Schema.optionalKey(Schema.String),
});
const decodeStatus = Schema.decodeUnknownOption(
  Schema.Struct({
    identities: Schema.Struct({ user: identity, bot: Schema.optionalKey(identity) }),
  }),
);
const decodeLogin = Schema.decodeUnknownOption(
  Schema.Struct({
    device_code: Schema.String,
    verification_url: Schema.optionalKey(Schema.String),
    verification_uri_complete: Schema.optionalKey(Schema.String),
  }),
);

// 只认可经过在线验证的用户身份。应用自身可用并不代表用户已登录。
export function cliIdentity(value: unknown): Auth {
  const decoded = decodeStatus(value);
  if (decoded._tag === "None") return unavailable;
  const { user, bot } = decoded.value.identities;
  return {
    status: user.available && user.verified === true ? "ready" : "disconnected",
    ...(bot?.appName ? { appName: bot.appName } : {}),
    authorizationUrl: null,
    error: null,
  };
}
const unavailable: Auth = { status: "unavailable", authorizationUrl: null, error: "CLI_FAILED" };

// Windows 上使用 npm 包内的原生程序，避免通过 shell 执行 .cmd 包装脚本。
export function createFeishuCli(
  platform: NodeJS.Platform,
  environment: NodeJS.ProcessEnv,
  home: string,
) {
  const path = environment.PATH ?? "";
  const binary =
    platform === "win32"
      ? (path
          .split(";")
          .filter(Boolean)
          .map((dir) =>
            NodePath.join(dir, "node_modules", "@larksuite", "cli", "bin", "lark-cli.exe"),
          )
          .find((file) => NodeFS.existsSync(file)) ?? "lark-cli.exe")
      : "lark-cli";
  const controller = new AbortController();
  const pending = new Map<string, string>();
  const loginFailed = new Set<string>();
  const checks = new Map<string, Promise<Auth>>();
  const env =
    platform === "win32"
      ? environment
      : {
          ...environment,
          PATH: [path, NodePath.join(home, ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin"]
            .filter(Boolean)
            .join(":"),
        };

  // 固定执行目录，禁止任务工作树中的本地配置影响授权。原始输出不传给前端。
  async function execute(args: string[], timeout = 15000) {
    return (
      await run(binary, args, {
        cwd: home,
        env,
        windowsHide: true,
        timeout,
        signal: controller.signal,
        maxBuffer: 4 * 1024 * 1024,
      })
    ).stdout;
  }

  // 版本探测与登录状态分开，便于明确区分未安装与未授权。
  async function version() {
    try {
      const value = (await execute(["--version"], 5000)).trim();
      return value.match(/\b\d+\.\d+\.\d+[\w.-]*/)?.[0] ?? "unknown";
    } catch (error) {
      return error instanceof Error && "code" in error && error.code === "ENOENT" ? null : "failed";
    }
  }

  // 每次调用显式绑定配置，避免改变用户终端和其他项目的默认应用。
  async function inspect(name: string): Promise<Auth> {
    try {
      const output = await execute(["--profile", name, "auth", "status", "--verify", "--json"]);
      return cliIdentity(JSON.parse(output));
    } catch {
      return unavailable;
    }
  }

  // 同时到达的任务共用一次在线核验，完成后不缓存授权结果。
  function verify(name: string) {
    const current = checks.get(name);
    if (current) return current;
    const result = inspect(name).finally(() => checks.delete(name));
    checks.set(name, result);
    return result;
  }

  async function listProfiles() {
    try {
      return decodeProfiles(JSON.parse(await execute(["profile", "list"])));
    } catch (error) {
      if (
        error instanceof Error &&
        ["stdout" in error && error.stdout, "stderr" in error && error.stderr].some(
          (output) => typeof output === "string" && /"subtype"\s*:\s*"not_configured"/.test(output),
        )
      )
        return [];
      throw error;
    }
  }

  async function check(
    connect: boolean,
    preferred?: string | null,
  ): Promise<Auth & Pick<FeishuBaseConnectionState, "cliProfile" | "cliProfiles">> {
    try {
      const entries = await listProfiles();
      if (!entries.length)
        return { status: "missing", authorizationUrl: null, error: "APP_NOT_CONFIGURED" };
      const selectedEntry = preferred
        ? entries.find((item) => item.name === preferred)
        : (entries.find((item) => item.active) ?? entries[0]);
      const selected = selectedEntry
        ? { name: selectedEntry.name, auth: await verify(selectedEntry.name) }
        : undefined;
      const cliProfiles = entries.map(({ name }) =>
        selected?.name === name
          ? {
              name,
              authorized: selected.auth.status === "ready",
              ...(selected.auth.appName ? { appName: selected.auth.appName } : {}),
            }
          : { name },
      );
      if (!selected) return { ...unavailable, cliProfiles, error: "PROFILE_MISSING" };
      const { name, auth } = selected;
      const result = { ...auth, cliProfile: name, cliProfiles };
      if (auth.status === "ready") {
        pending.delete(name);
        loginFailed.delete(name);
        return result;
      }
      const urlPending = pending.get(name);
      if (urlPending) return { ...result, status: "authorizing", authorizationUrl: urlPending };
      if (auth.status !== "disconnected" || !connect || !preferred) {
        return loginFailed.has(name) && auth.status === "disconnected"
          ? { ...result, error: "LOGIN_FAILED" }
          : result;
      }
      const login = await startLogin(name).catch(() => null);
      if (!login) return { ...result, error: "LOGIN_FAILED" };
      const { url, code } = login;
      pending.set(name, url.href);
      loginFailed.delete(name);
      void execute(
        ["--profile", name, "auth", "login", "--device-code", code, "--json"],
        600000,
      ).then(
        () => {
          pending.delete(name);
        },
        () => {
          pending.delete(name);
          loginFailed.add(name);
        },
      );
      return { ...result, status: "authorizing", authorizationUrl: url.href };
    } catch {
      return unavailable;
    }
  }

  async function startLogin(name: string) {
    const login = decodeLogin(
      JSON.parse(
        await execute([
          "--profile",
          name,
          "auth",
          "login",
          "--domain",
          "base",
          "--scope",
          "wiki:wiki:readonly",
          "--no-wait",
          "--json",
        ]),
      ),
    );
    if (login._tag === "None") return null;
    const url = URL.parse(
      login.value.verification_uri_complete ?? login.value.verification_url ?? "",
    );
    if (
      !url ||
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.port ||
      !/(^|\.)(feishu\.cn|larksuite\.com)$/.test(url.hostname)
    )
      return null;
    return { url, code: login.value.device_code };
  }

  // 分享标识已由合同层校验，不接受页面指定的命令或身份。
  async function readForm(
    origin: string,
    token: string,
    preferred?: string | null,
  ): Promise<FeishuBaseFormResult> {
    try {
      const profile = preferred;
      if (!profile) return { status: "unavailable", reason: "connector_unavailable" };
      const output = await execute(
        [
          "--profile",
          profile,
          "base",
          "+form-detail",
          "--share-token",
          token,
          "--as",
          "user",
          "--format",
          "json",
        ],
        30000,
      );
      return readFeishuFormDetail(origin, {
        structuredContent: { exit_code: 0, result: JSON.parse(output) },
      });
    } catch {
      return { status: "unavailable", reason: "read_failed" };
    }
  }
  // 密钥仅经标准输入交给官方 CLI，不写入命令行、日志或 T3 设置。
  async function addApp(appId: string, secret: Redacted.Redacted<string>) {
    try {
      const entries = await listProfiles();
      if (entries.some((entry) => entry.name === appId || entry.appId === appId))
        return "APP_EXISTS";
      const task = run(
        binary,
        ["profile", "add", "--name", appId, "--app-id", appId, "--app-secret-stdin"],
        {
          cwd: home,
          env,
          windowsHide: true,
          timeout: 30000,
          signal: controller.signal,
        },
      );
      const input = task.child.stdin;
      input?.on("error", () => task.child.kill());
      input?.end(Redacted.value(secret));
      await task;
      return null;
    } catch {
      return "APP_ADD_FAILED";
    }
  }
  return {
    version,
    check,
    readForm,
    addApp,
    profiles: async () => (await listProfiles()).map(({ name }) => ({ name })),
    verify,
    close: () => controller.abort(),
  };
}
