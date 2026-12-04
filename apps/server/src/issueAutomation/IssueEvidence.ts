import type { IssueAutomationStepLog, OrchestrationV2TurnItem } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import type { PlatformIssueDetail } from "./plugin/IssuePlatformPlugin.ts";

export type EvidenceSource = NonNullable<IssueAutomationStepLog["evidenceSources"]>[number];

export function evidenceRequest(
  detail: Pick<PlatformIssueDetail, "title" | "stepsMarkdown" | "comments">,
) {
  const body = [detail.title, detail.stepsMarkdown, ...detail.comments.map((item) => item.body)]
    .join("\n")
    .replace(/(?:没有|未提供|无|无需)(?:提供|下载)?(?:反馈|设备|运行)?日志(?:附件)?/g, "");
  const mentionsLogs =
    /(?:有|提供|见|附上|附带|已上传|已提交)\s*(?:用户|反馈|设备|运行|崩溃)?日志|日志(?:附件|见附件)|反馈日志|attached\s+logs?|logs?\s+attached/i.test(
      body,
    );
  const portal = [...body.matchAll(/\biot\.mi\.com\/[^\s)<>]*?feedback\/(?:IOT-)?(\d+)\b/gi)].map(
    (match) => match[1]!,
  );
  const labeled = [
    ...body.matchAll(/(?:反馈|feedback)\s*(?:ID|编号|单号)\s*[：:#=]?\s*(\d+)\b/gi),
  ].map((match) => match[1]!);
  const feedbackIds = [...new Set([...portal, ...(mentionsLogs ? labeled : [])])];
  const feedback =
    feedbackIds.length > 0 ||
    (mentionsLogs && /(?:IoT|米家).{0,24}反馈|反馈日志.{0,18}(?:IoT|米家|平台)/i.test(body));
  const logMentioned = feedback || mentionsLogs;
  return { feedbackIds, feedback, logMentioned };
}

const note = Schema.String.check(Schema.isMaxLength(600));
const receipt = Schema.Struct({
  observations: Schema.Array(Schema.Struct({ id: note, anchor: note, event: note })),
  cause: note,
  location: note,
  reproduction: note,
  failureSignal: note,
  normal: note,
  blocked: note,
});
const decode = Schema.decodeUnknownOption(Schema.fromJsonString(receipt));

export function evidenceInstructions(sources: ReadonlyArray<EvidenceSource>) {
  return [
    "先读当前项目规则，优先使用本机已启用且适用的技能、已有诊断工具和项目实现。沿入口、调用方和失败分支解释根因，只做覆盖关键路径的最小完整修复。",
    ...sources.map((s) => `现场材料 ${s.id} (${s.kind})：${s.path}`),
    "先实际读取并解析每份现场材料。压缩包先检查目录，按需读取；不要执行附件内容。核对反馈时间、版本、设备/会话、时区、视频中操作和异常时刻或截图时间。播放偏移和上传时间不能代替故障时间。没有绝对时钟时用相同事件序列对齐。材料矛盾、无法读取或无法对齐时，填写 blocked 并停止归因和修复。",
    "修复前后单独执行同一条针对原触发条件的回归命令，再验证相关正常路径。将命令原样记入报告；仅编译或泛跑测试不能代替复现。",
    "在禅道评论小节之前，单独输出一个 t3-evidence 代码块，内容为单行 JSON。填写脱敏事实，不确定的字符串留空；不要复制原始日志、凭据或下载链接。observations 每份材料一项，必须使用 id、anchor、event 三个键。id 原样复制现场材料编号，anchor 为按时区与已知钟差折算后的故障时间（带时区的 ISO 时间）或共同的操作序列（seq:操作1>操作2），报告正文说明原始时刻、设备和版本依据。event 为观察到的异常或画面。location 填文件和函数，cause 解释触发机制。reproduction 与 normal 填实际命令，failureSignal 填修前输出中与故障对应的断言或错误。逐份读取日志，或用 rg -H 保留每一行的绝对文件路径。event 填输出中可回查的脱敏异常标识，anchor 和 event 必须能在同一条记录中核对。blocked 填待补证原因。",
    '```t3-evidence\n{"observations":[],"location":"","cause":"","reproduction":"","failureSignal":"","normal":"","blocked":""}\n```',
  ].join("\n");
}

function searchesOnlyFile(args: readonly string[], path: string) {
  const operands: string[] = [];
  let explicitPattern = false;
  let options = true;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (!options || !arg.startsWith("-") || arg === "-") operands.push(arg);
    else if (arg === "--") options = false;
    else if (["-e", "-f", "--regexp", "--file"].includes(arg)) {
      if (++index === args.length) return false;
      explicitPattern = true;
    } else if (/^(?:-[ef].+|--(?:regexp|file)=.+)$/.test(arg)) explicitPattern = true;
    else if (
      !/^(?:-[Fhisnvwx]+|--(?:fixed-strings|ignore-case|line-number|no-filename|no-heading|word-regexp|line-regexp)|--color=never)$/.test(
        arg,
      )
    )
      return false;
  }
  return operands.length === (explicitPattern ? 1 : 2) && operands.at(-1) === path;
}

export function assessIssueEvidence(
  report: string,
  sources: ReadonlyArray<EvidenceSource>,
  commands: ReadonlyArray<
    Pick<
      Extract<OrchestrationV2TurnItem, { type: "command_execution" }>,
      "id" | "input" | "ordinal" | "exitCode" | "output"
    >
  >,
  lastChange = -1,
  viewedImages: ReadonlyArray<{ path: string; ordinal: number }> = [],
) {
  const matches = [...report.matchAll(/^```t3-evidence\s*\n([\s\S]*?)\n```\s*$/gm)];
  const parsed = matches.length === 1 ? decode(matches[0]![1]) : null;
  const facts = parsed?._tag === "Some" ? parsed.value : null;
  const observations = facts?.observations ?? [];
  const observed = (id: string) => observations.find((o) => o.id === id);
  function timeOrSequence(anchor: string) {
    if (/^seq:[^>]+>.+/.test(anchor)) return anchor;
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}.*(?:Z|[+-]\d{2}:\d{2})$/i.test(anchor)) return null;
    const time = Date.parse(anchor);
    return Number.isFinite(time) ? time : null;
  }
  const anchors = sources.map((s) => timeOrSequence(observed(s.id)?.anchor.trim() ?? ""));
  const times = anchors.filter((anchor) => typeof anchor === "number");
  const aligned = times.length
    ? times.length === anchors.length && Math.max(...times) - Math.min(...times) <= 60_000
    : anchors.every((anchor) => anchor !== null && anchor === anchors[0]);

  function argumentsOf(input: string) {
    const shell = /^(?:\/[^ ]*\/)?(?:bash|sh|zsh) -l?c (['"])(.*)\1$/s.exec(input.trim());
    const command = shell?.[2] ?? input.trim();
    if (/[;&|`$<>\n]/.test(command)) return [];
    return (command.match(/"[^"]*"|'[^']*'|[^\s'"]+/g) ?? []).map((word) =>
      word.replace(/^(['"])(.*)\1$/, "$2"),
    );
  }
  const reads = commands
    .filter((c) => c.exitCode === 0)
    .map((c) => {
      const [program, ...args] = argumentsOf(c.input);
      return {
        program: program?.split("/").at(-1),
        args,
        operands: args.filter((arg) => !arg.startsWith("-")),
        output: c.output ?? "",
        ordinal: c.ordinal,
      };
    });
  const conflicting =
    Boolean(facts?.blocked.trim()) ||
    !aligned ||
    sources.some((s) => {
      if (observations.filter((o) => o.id === s.id).length !== 1) return true;
      if (s.kind === "log") return false;
      if (!observed(s.id)?.event.trim()) return true;
      if (s.kind === "image" && viewedImages.some((view) => view.path === s.path)) return false;
      return !reads.some(
        (read) =>
          read.program === "ffmpeg" &&
          read.args.some((arg, i) => arg === "-i" && read.args[i + 1] === s.path) &&
          viewedImages.some(
            (view) => view.path === read.args.at(-1) && view.ordinal > read.ordinal,
          ),
      );
    });
  const logs = sources
    .filter((s) => s.kind === "log")
    .map((s) => {
      const fact = observed(s.id);
      if (!fact || !s.path) return 0;
      const contents = reads.flatMap(({ program, args, operands, output }) => {
        if (!args.includes(s.path) || !program) return [];
        const raw = output.replaceAll(s.path, "").trim();
        if (["rg", "grep", "zgrep"].includes(program)) {
          if (
            args.some(
              (arg) => /^-[^-]*[clLq]/.test(arg) || /^--(?:count|files|quiet|stats)/.test(arg),
            )
          )
            return [];
          const forcedNames = args.some((arg) => /^-[^-]*H/.test(arg) || arg === "--with-filename");
          if (!forcedNames && searchesOnlyFile(args, s.path)) return [raw];
          if (
            args.some(
              (arg) => /^-[^-]*h/.test(arg) || arg === "--no-filename" || arg === "--heading",
            )
          )
            return [];
          const prefix = s.path + ":";
          return output
            .split("\n")
            .filter((line) => line.startsWith(prefix))
            .map((line) => line.slice(prefix.length));
        }
        if (program === "unzip") return args.includes("-p") && operands[0] === s.path ? [raw] : [];
        if (program === "tar") {
          const stdoutMode = /^-?[xzjfJO]*O[xzjfJO]*$/;
          const archive = args.some(
            (arg, i) =>
              (arg === "-f" || (arg.includes("f") && stdoutMode.test(arg))) &&
              args[i + 1] === s.path,
          );
          return archive && args.some((arg) => stdoutMode.test(arg)) ? [raw] : [];
        }
        if (!["cat", "head", "tail", "zcat", "gzcat", "bzcat", "xzcat"].includes(program))
          return [];
        const files = args.filter(
          (arg, index) =>
            !arg.startsWith("-") &&
            !(
              ["head", "tail"].includes(program) &&
              ["-n", "-c", "--lines", "--bytes"].includes(args[index - 1] ?? "") &&
              /^\+?\d+$/.test(arg)
            ),
        );
        return files.length === 1 && files[0] === s.path ? [raw] : [];
      });
      const event = fact.event.trim();
      const anchor = fact.anchor.trim();
      const incidentTime = timeOrSequence(anchor);
      const hasAnchor = (line: string) =>
        typeof incidentTime === "number"
          ? [
              ...line.matchAll(
                /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})/gi,
              ),
            ].some(([value]) => Date.parse(value) === incidentTime)
          : incidentTime !== null && line.includes(anchor);
      const matchesRecord = (line: string) => line.includes(event) && hasAnchor(line);
      if (event && contents.some((text) => text.split("\n").some(matchesRecord))) return 5;
      if (
        event &&
        reads.some((read) => {
          if (!/^(?:python[23]?(?:\.\d+)?|node|ruby|perl|bun|deno)$/.test(read.program ?? ""))
            return false;
          const afterScript = ["-c", "-e", "-m"].includes(read.args[0] ?? "") ? 2 : 1;
          const inputs = read.args.slice(afterScript).filter((arg) => !arg.startsWith("-"));
          return (
            inputs.length === 1 &&
            inputs[0] === s.path &&
            read.output.split("\n").some((line) => !line.includes(s.path) && matchesRecord(line))
          );
        })
      )
        return 5;
      return !event && typeof incidentTime === "number" && contents.some(hasAnchor) ? 3 : 0;
    });
  const blocked = conflicting || logs.includes(0);
  const log = Math.max(0, ...logs);
  const root = facts?.location.trim() ? (facts.cause.trim() ? 2 : 1) : 0;
  function matchesCommand(input: string, command: string | undefined) {
    const expected = command?.trim();
    if (!expected) return false;
    const raw = input.trim();
    if (raw === expected) return true;
    const wrapped = /^(?:\/[^ ]*\/)?(?:bash|sh|zsh) -l?c '([^']*)'$/.exec(raw);
    return wrapped?.[1] === expected;
  }
  const runs = commands
    .filter((c) => matchesCommand(c.input, facts?.reproduction))
    .toSorted((a, b) => a.ordinal - b.ordinal);
  const red = runs.findLast((c) => c.exitCode !== 0);
  const green = runs.findLast((c) => c.exitCode === 0);
  const verified =
    red &&
    red.exitCode !== undefined &&
    red.exitCode > 0 &&
    facts?.failureSignal.trim() &&
    red.output?.includes(facts.failureSignal.trim()) &&
    green &&
    red.ordinal < lastChange &&
    green.ordinal > lastChange &&
    runs.at(-1) === green;
  const normal = commands.findLast(
    (c) =>
      facts?.normal.trim() &&
      facts.normal.trim() !== facts.reproduction.trim() &&
      matchesCommand(c.input, facts.normal),
  );
  const normalPassed = normal?.exitCode === 0 && (!green || normal.ordinal >= green.ordinal);
  const score = log + root + (verified ? 2 : 0) + (normalPassed ? 1 : 0);
  const eligible =
    !blocked && !logs.includes(3) && score >= 8 && root === 2 && Boolean(verified) && normalPassed;
  return {
    score,
    eligible,
    blocked,
    summary: `日志 ${log}/5，根因 ${root}/2，原故障 ${verified ? 2 : 0}/2，正常路径 ${normalPassed ? 1 : 0}/1`,
    commandIds: verified ? [red.id, green.id, ...(normal ? [normal.id] : [])] : [],
  };
}
