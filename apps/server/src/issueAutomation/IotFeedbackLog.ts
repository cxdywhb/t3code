// oxlint-disable effecttsgo/node-builtin-import -- The export journal uses local file locks and verifies downloaded file hashes.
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
import type { EvidenceSource } from "./IssueEvidence.ts";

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
const scalar = Schema.optional(Schema.Union([Schema.String, Schema.Number, Schema.Null]));
const textField = Schema.optional(Schema.NullOr(Schema.String));
const submission = Schema.Struct({
  taskId: scalar,
  task_id: scalar,
  url: textField,
  downloadUrl: textField,
  download_url: textField,
});
const decodeSubmission = Schema.decodeUnknownOption(submission);
const readSubmission = (value: unknown): typeof submission.Type => {
  if (typeof value === "string") return { url: value };
  const decoded = decodeSubmission(value);
  return decoded._tag === "Some" ? decoded.value : {};
};
const exportRow = Schema.Struct({
  ...submission.fields,
  id: scalar,
  name: textField,
  fileName: textField,
  taskName: textField,
  status: scalar,
  state: scalar,
});
const readExportRow = Schema.decodeUnknownSync(exportRow);
const exportPage = Schema.Struct({
  list: Schema.Array(exportRow),
  page: Schema.optional(Schema.Number),
  pageSize: Schema.optional(Schema.Number),
  total: Schema.optional(Schema.Number),
});
const decodeExportPage = Schema.decodeUnknownSync(exportPage);
function readExportPage(value: unknown): typeof exportPage.Type {
  if (Array.isArray(value)) return decodeExportPage({ list: value });
  if (typeof value === "object" && value !== null && !("list" in value)) {
    if ("items" in value) return decodeExportPage({ ...value, list: value.items });
    if ("rows" in value) return decodeExportPage({ ...value, list: value.rows });
    if ("result" in value) return readExportPage(value.result);
    if ("data" in value) return readExportPage(value.data);
  }
  return decodeExportPage(value);
}
const reply = Schema.Struct({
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
const isIssueAutomationError = Schema.is(IssueAutomationError);
const pending = (detail: string) =>
  new IssueAutomationError({ operation: "iotFeedbackLog", detail });

const budgetExceeded = () =>
  new IssueAutomationError({
    operation: "feedbackBudget",
    detail: "待补证：本次材料超出下载上限，请减少附件或拆分日志后重试。",
  });

function exactId(value: string | number | null | undefined) {
  if (typeof value === "number") return Number.isSafeInteger(value) ? String(value) : undefined;
  return value && value.trim() === value && !value.includes("***") ? value : undefined;
}

function exportId(row: typeof exportRow.Type) {
  const id = [row.id, row.taskId, row.task_id].find((value) => value != null && value !== "");
  return exactId(id);
}

function intactUrl(value: string | null | undefined) {
  const url = value ? URL.parse(value) : null;
  return url?.protocol === "https:" &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash &&
    !url.href.includes("***")
    ? url.href
    : undefined;
}

function exportUrl(row: typeof submission.Type) {
  return row.url || row.downloadUrl || row.download_url;
}

const exportPageSize = 200;
const maxExportPageReads = 50;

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
  function* (
    input: {
      stateDir: string;
      bindingKey: string;
      issueKey: string;
      feedbackId: string;
      maxBytes: number;
      workers: Semaphore.Semaphore;
      bindings: string;
      command: string;
      run: ProcessRunner.ProcessRunner["Service"]["run"];
      onWaiting?: (message: string) => Effect.Effect<void, IssueAutomationError>;
    } & (
      | { inputsDirectory: string; retained?: never }
      | { retained: Pick<EvidenceSource, "path" | "feedbackVerified">; inputsDirectory?: never }
    ),
  ) {
    if (!/^\d+$/.test(input.feedbackId)) return yield* pending("待补证：反馈编号无效。");
    if (!Number.isSafeInteger(input.maxBytes) || input.maxBytes <= 0)
      return yield* budgetExceeded();
    const io = <T>(f: () => Promise<T>) =>
      Effect.tryPromise({
        try: f,
        catch: (cause) =>
          isIssueAutomationError(cause) ? cause : pending("待补证：无法读取或保存 IoT 导出记录。"),
      });
    const fileStat = async (file: string) => {
      const stat = await NodeFSP.lstat(file);
      if (!stat.isFile() || !stat.size) throw new Error();
      if (stat.size > Math.min(input.maxBytes, cliMaxBytes)) throw budgetExceeded();
      return stat;
    };
    const retained = input.retained;
    if (retained?.feedbackVerified)
      return yield* io(async () => ({
        path: retained.path,
        size: (await fileStat(retained.path)).size,
      }));

    const platform = yield* HostProcess.Platform;
    const bindings = decodeBindings(input.bindings);
    const config = bindings._tag === "Some" ? bindings.value[input.bindingKey] : undefined;
    if (!config) return yield* pending("待补证：当前产品尚未绑定本机 IoT 账号和 Region。");
    const key = NodeCrypto.createHash("sha256")
      .update(
        [input.bindingKey, input.issueKey, input.feedbackId, config.profile, config.region].join(
          "\0",
        ),
      )
      .digest("hex");
    const dir = NodePath.join(input.stateDir, "issue-automation-assets", "feedback", key);
    const journal = NodePath.join(dir, "export.json");
    const recovery = `请在绑定的 IoT 账号核对反馈 ${input.feedbackId}，按运维说明用已核实的导出 ID 或原文件恢复记录 ${key} 后重试。`;
    const notListed = new IssueAutomationError({
      operation: "feedbackNotListed",
      detail: `待补证：IoT 查询未找到已核定的导出 ID。${recovery}`,
    });
    const waiting = new IssueAutomationError({
      operation: "waitingForFeedback",
      detail: "反馈日志仍在准备中。",
    });
    const save = (record: typeof feedbackExportReceipt.Type) =>
      io(async () => {
        const temp = journal + "." + NodeCrypto.randomUUID();
        await NodeFSP.writeFile(temp, JSON.stringify(record), { mode: 0o600 });
        await NodeFSP.rename(temp, journal);
      });
    const call = <A>(
      args: string[],
      decode: (value: unknown) => A,
      onSpawn?: () => void,
      download = false,
    ) =>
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
          maxOutputBytes: args[1] === "list" ? 512 * 1024 : 64 * 1024,
        })
        .pipe(
          Effect.mapError(() =>
            pending("待补证：本机 IoT 工具不可用或请求超时，请核对已提交的任务。"),
          ),
          Effect.flatMap((result) => {
            const invalid = () =>
              pending("待补证：IoT 工具未返回可用结果，请检查登录、权限或任务进度。");
            if (result.code !== 0) {
              if (args[1] === "download" && result.stderr.includes("没有找到导出任务 ID="))
                return Effect.fail(notListed);
              if (args[1] === "wait" && result.stderr.includes("等待导出任务超时"))
                return Effect.fail(result.stderr.includes("没有找到") ? notListed : waiting);
              return Effect.fail(invalid());
            }
            return Effect.try({
              try: () => {
                const json = decodeJson(result.stdout);
                return decode(
                  typeof json === "object" && json !== null && "result" in json
                    ? json.result
                    : json,
                );
              },
              catch: invalid,
            });
          }),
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
        (error) => !retained && error.operation === "feedbackLocked",
        () =>
          Effect.gen(function* () {
            if (input.onWaiting)
              yield* input.onWaiting(`等待同一反馈 ${input.feedbackId} 的导出。`);
            yield* claim.pipe(
              // oxlint-disable-next-line t3code/no-unbounded-retry -- acquireIotFeedbackLog bounds the entire export, including this lock wait, to ten minutes.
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
    const verifiedBinding =
      config.confirmedFeedbackIds?.includes(input.feedbackId) ||
      (config.model !== undefined && verifiedModel === config.model);
    if (
      retained &&
      (!verifiedBinding ||
        !previous?.file ||
        previous.name !== undefined ||
        !exactId(previous.taskId))
    ) {
      return yield* pending(`待补证：旧任务的反馈文件缺少可核实的导出记录。${recovery}`);
    }
    if (!verifiedBinding) {
      let found = false;
      if (config.model) {
        for (let page = 1; page <= 5; page++) {
          const records = yield* call(
            [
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
            ],
            readReply,
          );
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
    if (previous?.name !== undefined) {
      // 旧版可能把同名任务的文件记入缓存；补录 ID 后也必须重新按 ID 下载。
      const {
        name: _name,
        file: _file,
        downloadDirectory: _downloadDirectory,
        ...receipt
      } = previous;
      previous = receipt;
      yield* save(previous);
    }
    if (previous?.taskId !== undefined && !exactId(previous.taskId))
      return yield* pending(`待补证：回执中的导出 ID 无效。${recovery}`);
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
        const stat = await fileStat(path);
        if (sourceDir === dir && file.toLowerCase().endsWith(".zip")) {
          await using handle = await NodeFSP.open(path, "r");
          const prefix = Buffer.alloc(2);
          await handle.read(prefix, 0, prefix.length, 0);
          if (!prefix.equals(Buffer.from("PK"))) throw new Error();
        }
        if (retained) {
          const savedStat = await fileStat(retained.path);
          if (
            savedStat.size !== stat.size ||
            (savedStat.dev === stat.dev && savedStat.ino === stat.ino)
          )
            throw new Error();
          const digest = async (file: string) => {
            const hash = NodeCrypto.createHash("sha256");
            for await (const chunk of NodeFS.createReadStream(file, { end: stat.size - 1 }))
              hash.update(chunk);
            return hash.digest("hex");
          };
          const [original, saved] = await Promise.all([digest(path), digest(retained.path)]);
          if (original !== saved) throw new Error();
          return { path: retained.path, size: savedStat.size };
        }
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
      const auth = yield* call(["auth", "verify", ...profile], readReply);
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
        readSubmission,
        () => {
          // ProcessRunner calls this synchronously after spawn. A pre-spawn interruption leaves only the expiring lock.
          NodeFS.writeFileSync(journal, JSON.stringify({ submitted }), { flag: "wx", mode: 0o600 });
        },
      );
      const taskId = exactId(result.taskId ?? result.task_id);
      previous = taskId ? { taskId } : { submitted };
      if (verifiedModel) previous = { ...previous, verifiedModel };
      yield* save(previous);
      if (!taskId) direct = intactUrl(exportUrl(result));
    }
    const taskId = previous.taskId;
    if (!direct && !taskId)
      return yield* pending(`待补证：提交回执缺少可核实的导出 ID。${recovery}`);
    let selector: string[] = [];
    let nameFilter: string[] = [];
    let exactRowUrl: string | undefined;
    if (taskId) {
      selector = [...profile, "--task-id", taskId, "--page-size", String(exportPageSize)];
      if (input.onWaiting)
        yield* input.onWaiting(`等待反馈 ${input.feedbackId} 的 IoT 日志（${taskId}）。`);
      let reads = 0;
      const row = yield* call(
        ["exports", "wait", ...selector, "--timeout", "45", "--interval", "10"],
        readExportRow,
      ).pipe(
        Effect.catchIf(
          (error) => error.operation === "feedbackNotListed",
          () =>
            Effect.gen(function* () {
              for (let page = 1; reads < maxExportPageReads; page++) {
                reads++;
                const result = yield* call(
                  [
                    "exports",
                    "list",
                    ...profile,
                    "--page",
                    String(page),
                    "--page-size",
                    String(exportPageSize),
                  ],
                  readExportPage,
                );
                const match = result.list.find((item) => exportId(item) === taskId);
                if (match) {
                  const status = String(match.status ?? match.state).toLowerCase();
                  if (["-1", "failed", "failure", "error"].includes(status))
                    return yield* pending(`待补证：IoT 导出任务执行失败。${recovery}`);
                  if (exportUrl(match)) return match;
                  return yield* waiting;
                }
                if (result.page !== undefined && result.page !== page)
                  return yield* pending(`待补证：IoT 导出列表返回了不同的页码。${recovery}`);
                const size = result.pageSize ?? result.list.length;
                if (
                  !result.list.length ||
                  (result.total !== undefined && page * size >= result.total)
                )
                  return yield* notListed;
              }
              return yield* pending(`待补证：本次导出列表查询已达上限。${recovery}`);
            }),
        ),
        Effect.retry({ times: 3, while: (error) => error.operation === "feedbackNotListed" }),
        Effect.retry({ times: 12, while: (error) => error.operation === "waitingForFeedback" }),
      );
      if (exportId(row) !== taskId)
        return yield* pending(`待补证：IoT 返回的导出 ID 与回执不符。${recovery}`);
      const name = row.name || row.fileName || row.taskName;
      if (name && !name.includes("***")) nameFilter = ["--name", name];
      exactRowUrl = intactUrl(exportUrl(row));
    }
    downloadDir = yield* io(() => NodeFSP.mkdtemp(NodePath.join(dir, "download-")));
    previous = { ...previous, downloadDirectory: NodePath.basename(downloadDir) };
    yield* save(previous);
    const download = (args: string[]) =>
      call(
        ["exports", "download", ...args, "--output-dir", downloadDir],
        readReply,
        undefined,
        true,
      );
    const result = yield* download(direct ? ["--url", direct] : [...selector, ...nameFilter]).pipe(
      Effect.catchIf(
        (error) => error.operation === "feedbackNotListed" && nameFilter.length > 0,
        () => download(selector),
      ),
      Effect.catchIf(
        (error) => error.operation === "feedbackNotListed",
        (error) => (exactRowUrl ? download(["--url", exactRowUrl]) : Effect.fail(error)),
      ),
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
  (work, input) => (input.retained ? work : input.workers.withPermits(1)(work)),
  Effect.timeoutOrElse({
    duration: "10 minutes",
    orElse: () => Effect.fail(pending("待补证：IoT 导出等待超时，已保留回执，可稍后重试。")),
  }),
);
