// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import { lock } from "proper-lockfile";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as Schedule from "effect/Schedule";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as Semaphore from "effect/Semaphore";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { IssueAutomationError } from "@t3tools/contracts";
import * as ProcessRunner from "../processRunner.ts";

const binding = Schema.Struct({
  profile: Schema.NonEmptyString,
  model: Schema.optional(Schema.NonEmptyString),
  confirmedFeedbackIds: Schema.optional(Schema.Array(Schema.String)),
  region: Schema.Literals(["cn", "de", "mos", "or", "mb", "sgp"]),
});
const decodeBindings = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, binding)),
);
export const feedbackExportReceipt = Schema.Struct({
  taskId: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.String),
  submitted: Schema.optionalKey(Schema.String),
  file: Schema.optionalKey(Schema.String),
  downloadDirectory: Schema.optionalKey(Schema.String),
  verifiedModel: Schema.optionalKey(Schema.String),
});
const decodeState = Schema.decodeUnknownSync(Schema.fromJsonString(feedbackExportReceipt));
const reply = Schema.Struct({
  taskId: Schema.optional(Schema.Union([Schema.String, Schema.Number])),
  taskName: Schema.optional(Schema.String),
  url: Schema.optional(Schema.String),
  environment: Schema.optional(Schema.String),
  path: Schema.optional(Schema.String),
  list: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: Schema.Union([Schema.String, Schema.Number]),
        model: Schema.String,
        region: Schema.String,
      }),
    ),
  ),
  total: Schema.optional(Schema.Number),
});
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const readReply = Schema.decodeUnknownSync(reply);
const pending = (detail: string) =>
  new IssueAutomationError({ operation: "iotFeedbackLog", detail });

// The companion CLI enforces this per file, including when Content-Length is missing.
const cliMaxBytes = 200 * 1024 * 1024;
const limitFileSize = [
  "import os, resource, sys",
  "limit = int(sys.argv[1])",
  "_, hard = resource.getrlimit(resource.RLIMIT_FSIZE)",
  "limit = min(limit, hard) if hard != resource.RLIM_INFINITY else limit",
  "resource.setrlimit(resource.RLIMIT_FSIZE, (limit, limit))",
  "os.execvp(sys.argv[2], sys.argv[2:])",
].join("\n");

export const acquireIotFeedbackLog = Effect.fn("IssueAutomationService.acquireIotFeedbackLog")(
  function* (input: {
    stateDir: string;
    bindingKey: string;
    issueKey: string;
    feedbackId: string;
    inputsDirectory: string;
    maxBytes: number;
    workers: Semaphore.Semaphore;
    bindings: string;
    command: string;
    run: ProcessRunner.ProcessRunner["Service"]["run"];
    onWaiting?: (message: string) => Effect.Effect<void, IssueAutomationError>;
  }) {
    const platform = yield* HostProcess.Platform;
    const bindings = decodeBindings(input.bindings);
    const config = bindings._tag === "Some" ? bindings.value[input.bindingKey] : undefined;
    if (!config) return yield* pending("待补证：当前产品尚未绑定本机 IoT 账号和 Region。");
    if (!/^\d+$/.test(input.feedbackId)) return yield* pending("待补证：反馈编号无效。");
    if (!Number.isSafeInteger(input.maxBytes) || input.maxBytes <= 0)
      return yield* pending("待补证：现场材料已达到本次任务的下载上限。");
    const key = NodeCrypto.createHash("sha256")
      .update(
        [input.bindingKey, input.issueKey, input.feedbackId, config.profile, config.region].join(
          "\0",
        ),
      )
      .digest("hex");
    const dir = NodePath.join(input.stateDir, "issue-automation-assets", "feedback", key);
    const journal = NodePath.join(dir, "export.json");
    const io = <T>(f: () => Promise<T>) =>
      Effect.tryPromise({ try: f, catch: () => pending("待补证：无法读取或保存 IoT 导出记录。") });
    const save = (record: typeof feedbackExportReceipt.Type) =>
      io(async () => {
        const temp = journal + "." + NodeCrypto.randomUUID();
        await NodeFSP.writeFile(temp, JSON.stringify(record), { mode: 0o600 });
        await NodeFSP.rename(temp, journal);
      });
    const call = (args: string[], onSpawn?: () => void, download = false) =>
      input
        .run({
          ...(download && platform !== "win32"
            ? {
                command: "python3",
                args: [
                  "-c",
                  limitFileSize,
                  String(Math.min(input.maxBytes, cliMaxBytes)),
                  input.command,
                  ...args,
                ],
              }
            : { command: input.command, args }),
          onSpawn,
          cwd: dir,
          timeout: "75 seconds",
          maxOutputBytes: args[0] === "feedback" && args[1] === "list" ? 512 * 1024 : 64 * 1024,
        })
        .pipe(
          Effect.mapError(() =>
            pending("待补证：本机 IoT 工具不可用或请求超时，请核对已提交的任务。"),
          ),
          Effect.flatMap((result) =>
            result.code !== 0 && args[1] === "wait" && result.stderr.includes("等待导出任务超时")
              ? Effect.fail(
                  new IssueAutomationError({
                    operation: result.stderr.includes("没有找到")
                      ? "feedbackNotListed"
                      : "waitingForFeedback",
                    detail: result.stderr.includes("没有找到")
                      ? "待补证：IoT 平台无法找到已提交的导出任务，请核对原任务。"
                      : "反馈日志仍在准备中。",
                  }),
                )
              : Effect.try({
                  try: () => {
                    if (result.code !== 0) throw new Error();
                    const json = decodeJson(result.stdout);
                    return readReply(
                      typeof json === "object" && json !== null && "result" in json
                        ? json.result
                        : json,
                    );
                  },
                  catch: () =>
                    pending("待补证：IoT 工具未返回可用结果，请检查登录、权限或任务进度。"),
                }),
          ),
        );
    yield* io(() => NodeFSP.mkdir(dir, { recursive: true, mode: 0o700 }));
    const claim = Effect.acquireRelease(
      Effect.tryPromise({
        try: () => lock(dir, { stale: 120_000, update: 10_000, realpath: false }),
        catch: (error) =>
          (error as NodeJS.ErrnoException).code === "ELOCKED"
            ? new IssueAutomationError({
                operation: "feedbackLocked",
                detail: "等待同一反馈的导出。",
              })
            : pending("待补证：无法锁定本机 IoT 导出记录。"),
      }),
      (release) => Effect.promise(() => release()).pipe(Effect.ignoreCause({ log: true })),
    );
    yield* claim.pipe(
      Effect.catchIf(
        (error) => error.operation === "feedbackLocked",
        () =>
          Effect.gen(function* () {
            if (input.onWaiting)
              yield* input.onWaiting(`等待同一反馈 ${input.feedbackId} 的导出。`);
            yield* claim.pipe(
              Effect.retry({
                while: (error) => error.operation === "feedbackLocked",
                schedule: Schedule.spaced("5 seconds"),
              }),
            );
          }),
      ),
    );
    yield* io(() => NodeFSP.mkdir(dir, { recursive: true, mode: 0o700 }));
    let previous = yield* io(async () => {
      try {
        return decodeState(await NodeFSP.readFile(journal, "utf8"));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
    });
    const profile = ["--profile", config.profile];
    const formatTime = new Intl.DateTimeFormat("sv-SE", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    });
    const now = yield* Clock.currentTimeMillis;
    let verifiedModel = previous?.verifiedModel;
    if (
      !config.confirmedFeedbackIds?.includes(input.feedbackId) &&
      (!config.model || verifiedModel !== config.model)
    ) {
      let found = false;
      if (config.model) {
        for (let page = 1; page <= 5; page++) {
          const records = yield* call([
            "feedback",
            "list",
            ...profile,
            "--region",
            config.region,
            "--model",
            config.model,
            "--status",
            "all",
            "--start",
            formatTime.format(now - 30 * 86400_000),
            "--end",
            formatTime.format(now),
            "--page",
            String(page),
            "--page-size",
            "20",
          ]);
          if (
            records.list?.some(
              (row) =>
                String(row.id) === input.feedbackId &&
                (typeof row.id === "string" || Number.isSafeInteger(row.id)) &&
                row.model === config.model &&
                row.region === config.region,
            )
          ) {
            verifiedModel = config.model;
            found = true;
            break;
          }
          if (!records.list || records.list.length < 20 || page * 20 >= (records.total ?? Infinity))
            break;
        }
      }
      if (!found)
        return yield* pending(
          "待补证：无法核实反馈所属的设备型号和 Region。请由产品管理员在 IoT 平台核实后，将反馈编号加入本产品绑定的 confirmedFeedbackIds。",
        );
    }
    if (previous && verifiedModel !== previous.verifiedModel && verifiedModel) {
      previous = { ...previous, verifiedModel };
      yield* save(previous);
    }

    const copy = (sourceDir: string, file: string) =>
      io(async () => {
        if (
          !file ||
          file.startsWith(".") ||
          NodePath.basename(file) !== file ||
          file === "export.json"
        )
          throw new Error();
        const path = NodePath.join(sourceDir, file);
        const stat = await NodeFSP.lstat(path);
        if (!stat.isFile() || !stat.size || stat.size > input.maxBytes) throw new Error();
        const dest = NodePath.join(
          input.inputsDirectory,
          `feedback-${input.feedbackId}-${file.slice(-100)}`,
        );
        const flags = NodeFS.constants.COPYFILE_FICLONE | NodeFS.constants.COPYFILE_EXCL;
        await NodeFSP.copyFile(path, dest, flags);
        if (sourceDir === dir && stat.nlink > 1) {
          // Legacy task inputs are hard links. Detach the cached inode before another retry can reuse it.
          const isolated = NodePath.join(dir, ".isolate-" + NodeCrypto.randomUUID());
          try {
            await NodeFSP.copyFile(dest, isolated, flags);
            await NodeFSP.rename(isolated, path);
          } finally {
            await NodeFSP.rm(isolated, { force: true });
          }
        }
        return { path: dest, size: stat.size };
      });
    let downloadDir = dir;
    if (previous?.downloadDirectory) {
      if (!/^download-[a-zA-Z0-9]{6}$/.test(previous.downloadDirectory))
        return yield* pending("待补证：导出记录的下载目录无效。");
      downloadDir = NodePath.join(dir, previous.downloadDirectory);
    }
    if (previous?.file) {
      yield* io(() => NodeFSP.utimes(dir, now / 1000, now / 1000));
      return yield* copy(downloadDir, previous.file);
    }
    if (previous?.downloadDirectory) {
      // The companion CLI publishes a validated, nonempty file atomically. Hidden .part files are incomplete.
      const entries = yield* io(() =>
        NodeFSP.readdir(downloadDir, { withFileTypes: true }).catch(
          (error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return [];
            throw error;
          },
        ),
      );
      const finished = entries.filter((entry) => !entry.name.startsWith(".") && entry.isFile());
      if (finished.length === 1) {
        const file = finished[0]!.name;
        const evidence = yield* copy(downloadDir, file);
        yield* save({ ...previous, file });
        return evidence;
      }
      if (finished.length > 1)
        return yield* pending("待补证：暂存目录包含多个导出文件，请人工确认。");
      yield* io(() => NodeFSP.rm(downloadDir, { recursive: true, force: true }));
    }
    if (platform === "win32" && input.maxBytes < cliMaxBytes)
      return yield* pending(
        "待补证：任务剩余预算不足以预留 IoT 工具的 200 MiB 单文件上限，请分开提供材料。",
      );
    let direct: string | undefined;
    if (!previous) {
      const auth = yield* call(["auth", "verify", ...profile]);
      if (
        auth.environment &&
        auth.environment !== (config.region === "cn" ? "mainland" : "overseas")
      )
        return yield* pending("待补证：IoT 账号环境与产品 Region 不匹配。");
      const submitted = formatTime.format(now);
      const result = yield* call(
        [
          "feedback",
          "log-export",
          ...profile,
          "--id",
          input.feedbackId,
          "--region",
          config.region,
          "--confirm",
        ],
        () => {
          // ProcessRunner calls this synchronously after spawn. A pre-spawn interruption leaves only the expiring lock.
          NodeFS.writeFileSync(journal, JSON.stringify({ submitted }), { flag: "wx", mode: 0o600 });
        },
      );
      previous = result.taskId
        ? { taskId: String(result.taskId) }
        : result.taskName
          ? { name: result.taskName, submitted }
          : { submitted };
      if (verifiedModel) previous = { ...previous, verifiedModel };
      yield* save(previous);
      const url = result.url ? URL.parse(result.url) : null;
      if (
        !result.taskId &&
        !result.taskName &&
        url?.protocol === "https:" &&
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash &&
        !url.href.includes("***")
      )
        direct = url.href;
    }
    const selector = previous.taskId
      ? ["--task-id", previous.taskId]
      : previous.name && previous.submitted
        ? ["--name", previous.name, "--submitted-after", previous.submitted]
        : [];
    if (!direct && !selector.length)
      return yield* pending(
        `待补证：无法确认反馈 ${input.feedbackId} 是否已提交。请在对应 IoT 账号核对，并按运维说明恢复导出记录 ${key}。`,
      );
    if (!direct) {
      if (input.onWaiting)
        yield* input.onWaiting(
          `等待反馈 ${input.feedbackId} 的 IoT 日志（${previous.taskId ?? previous.name}）。`,
        );
      yield* call(["exports", "wait", ...profile, ...selector, "--timeout", "45"]).pipe(
        Effect.retry({ times: 3, while: (error) => error.operation === "feedbackNotListed" }),
        Effect.retry({ times: 12, while: (error) => error.operation === "waitingForFeedback" }),
      );
    }
    downloadDir = yield* io(() => NodeFSP.mkdtemp(NodePath.join(dir, "download-")));
    previous = { ...previous, downloadDirectory: NodePath.basename(downloadDir) };
    yield* save(previous);
    const result = yield* call(
      [
        "exports",
        "download",
        ...(direct ? ["--url", direct] : [...profile, ...selector]),
        "--output-dir",
        downloadDir,
      ],
      undefined,
      true,
    ).pipe(
      Effect.ensuring(
        Effect.promise(async () => {
          for (const entry of await NodeFSP.readdir(downloadDir, { withFileTypes: true })) {
            if (entry.isFile() && entry.name.startsWith(".") && entry.name.endsWith(".part"))
              await NodeFSP.rm(NodePath.join(downloadDir, entry.name), { force: true });
          }
        }).pipe(Effect.ignoreCause({ log: true })),
      ),
    );
    if (
      !result.path ||
      !NodePath.isAbsolute(result.path) ||
      (yield* io(() => NodeFSP.realpath(NodePath.dirname(result.path!)))) !==
        (yield* io(() => NodeFSP.realpath(downloadDir)))
    )
      return yield* pending("待补证：未取得本次导出的本地文件。");
    const file = NodePath.basename(result.path);
    const evidence = yield* copy(downloadDir, file);
    yield* save({ ...previous, file });
    return evidence;
  },
  Effect.scoped,
  (work, input) => input.workers.withPermits(1)(work),
  Effect.timeoutOrElse({
    duration: "10 minutes",
    orElse: () => Effect.fail(pending("待补证：IoT 导出等待超时，已保留回执，可稍后重试。")),
  }),
);
