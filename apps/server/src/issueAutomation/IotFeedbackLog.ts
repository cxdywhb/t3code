// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { IssueAutomationError } from "@t3tools/contracts";
import * as ProcessRunner from "../processRunner.ts";

const binding = Schema.Struct({
  profile: Schema.NonEmptyString,
  region: Schema.Literals(["cn", "de", "mos", "or", "mb", "sgp"]),
});
const decodeBindings = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, binding)),
);
const state = Schema.Struct({
  taskId: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.String),
  submitted: Schema.optionalKey(Schema.String),
  file: Schema.optionalKey(Schema.String),
});
const decodeState = Schema.decodeUnknownSync(Schema.fromJsonString(state));
const reply = Schema.Struct({
  taskId: Schema.optional(Schema.Union([Schema.String, Schema.Number])),
  taskName: Schema.optional(Schema.String),
  url: Schema.optional(Schema.String),
  path: Schema.optional(Schema.String),
});
const decodeJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const readReply = Schema.decodeUnknownSync(reply);
const pending = (detail: string) =>
  new IssueAutomationError({ operation: "iotFeedbackLog", detail });

export const acquireIotFeedbackLog = Effect.fn("IssueAutomationService.acquireIotFeedbackLog")(
  function* (input: {
    stateDir: string;
    bindingKey: string;
    issueKey: string;
    feedbackId: string;
    bindings: string;
    command: string;
    run: ProcessRunner.ProcessRunner["Service"]["run"];
    onWaiting?: (message: string) => Effect.Effect<void, IssueAutomationError>;
  }) {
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
    const io = <T>(f: () => Promise<T>) =>
      Effect.tryPromise({ try: f, catch: () => pending("待补证：无法读取或保存 IoT 导出记录。") });
    const save = (record: typeof state.Type) =>
      io(async () => {
        const temp = journal + "." + NodeCrypto.randomUUID();
        await NodeFSP.writeFile(temp, JSON.stringify(record), { mode: 0o600 });
        await NodeFSP.rename(temp, journal);
      });
    const call = (args: string[]) =>
      input
        .run({
          command: input.command,
          args,
          cwd: dir,
          timeout: "75 seconds",
          maxOutputBytes: 64 * 1024,
        })
        .pipe(
          Effect.mapError(() =>
            pending("待补证：本机 IoT 工具不可用或请求超时，请核对已提交的任务。"),
          ),
          Effect.flatMap((result) =>
            result.code !== 0 && args[1] === "wait" && result.stderr.includes("等待导出任务超时")
              ? Effect.fail(
                  new IssueAutomationError({
                    operation: "waitingForFeedback",
                    detail: "反馈日志仍在准备中。重新执行将继续跟踪原导出任务。",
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
    let previous = yield* io(async () => {
      try {
        return decodeState(await NodeFSP.readFile(journal, "utf8"));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
    });
    const checkedPath = (file: string) =>
      io(async () => {
        if (!file || NodePath.basename(file) !== file || file === "export.json") throw new Error();
        const path = NodePath.join(dir, file);
        const stat = await NodeFSP.lstat(path);
        if (!stat.isFile() || !stat.size) throw new Error();
        return path;
      });
    if (previous?.file) return yield* checkedPath(previous.file);
    const profile = ["--profile", config.profile];
    let direct: string | undefined;
    if (!previous) {
      yield* call(["auth", "verify", ...profile]);
      // Reserve before submitting. An interrupted or ambiguous submission must never be replayed.
      yield* io(() => NodeFSP.writeFile(journal, "{}", { flag: "wx", mode: 0o600 }));
      const submitted = new Intl.DateTimeFormat("sv-SE", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
      }).format(yield* Clock.currentTimeMillis);
      const result = yield* call([
        "feedback",
        "log-export",
        ...profile,
        "--id",
        input.feedbackId,
        "--region",
        config.region,
        "--confirm",
      ]);
      previous = result.taskId
        ? { taskId: String(result.taskId) }
        : result.taskName
          ? { name: result.taskName, submitted }
          : {};
      yield* save(previous);
      direct =
        result.url?.startsWith("https://") && !result.url.includes("***") ? result.url : undefined;
    }
    const selector = previous.taskId
      ? ["--task-id", previous.taskId]
      : previous.name && previous.submitted
        ? ["--name", previous.name, "--submitted-after", previous.submitted]
        : [];
    if (!direct && !selector.length)
      return yield* pending("待补证：反馈日志已请求，缺少可核对的导出标识，请核对原任务。");
    if (!direct) {
      if (input.onWaiting)
        yield* input.onWaiting(
          `等待反馈 ${input.feedbackId} 的 IoT 日志（${previous.taskId ?? previous.name}）。`,
        );
      yield* call(["exports", "wait", ...profile, ...selector, "--timeout", "45"]).pipe(
        Effect.retry({ times: 3, while: (error) => error.operation === "waitingForFeedback" }),
      );
    }
    const result = yield* call([
      "exports",
      "download",
      ...(direct ? ["--url", direct] : [...profile, ...selector]),
      "--output-dir",
      dir,
    ]);
    if (!result.path || NodePath.dirname(NodePath.resolve(result.path)) !== dir)
      return yield* pending("待补证：未取得本次导出的本地文件。");
    const file = NodePath.basename(result.path);
    const path = yield* checkedPath(file);
    yield* save({ ...previous, file });
    return path;
  },
);
