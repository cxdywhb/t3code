import { TurnItemId } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import { feedbackLogPlan, feedbackSkillInstructions } from "./FeedbackLogs.ts";
import { assessCrossReview, assessIssueEvidence } from "./IssueEvidence.ts";

const sources = [
  { id: "log-1", kind: "log" as const, path: "/evidence/application.log" },
  { id: "video-2", kind: "video" as const, path: "/evidence/clip.mp4" },
];
const observations = [
  { id: "log-1", anchor: "2026-01-02T08:42:19Z", event: "RECORD_MISSING" },
  { id: "video-2", anchor: "2026-01-02T16:42:19+08:00", event: "empty row" },
];
const facts = {
  observations,
  cause: "refresh clears the selected row",
  location: "refresh.ts:20",
  reproduction: "test refresh-row",
  failureSignal: "expected row to remain",
  normal: "test refresh-empty",
  blocked: "",
};
const report = (overrides: Partial<typeof facts> = {}) =>
  ["```t3-evidence", JSON.stringify({ ...facts, ...overrides }), "```"].join("\n");
const command = (ordinal: number, input: string, exitCode: number, output: string) => ({
  id: TurnItemId.make("command-" + ordinal),
  ordinal,
  input,
  exitCode,
  output,
});
const reads = command(0, "cat /evidence/application.log", 0, "2026-01-02T08:42:19Z RECORD_MISSING");
const frames = command(1, "ffmpeg -i /evidence/clip.mp4 -frames:v 1 /tmp/frame.png", 0, "");
const before = command(2, facts.reproduction, 1, facts.failureSignal);
const after = command(4, facts.reproduction, 0, "pass");
const normal = command(5, facts.normal, 0, "pass");
const runs = [reads, frames, before, after, normal];
const views = [{ path: "/tmp/frame.png", ordinal: 6 }];
const assess = (commands = runs, edit = 3, receipt = report(), images = views) =>
  assessIssueEvidence(receipt, sources, commands, edit, images);

describe("issue evidence release decisions", () => {
  it("distinguishes unverified material from conflicting observations and optional logs", () => {
    expect(assessIssueEvidence("No feedback log", [], []).blocker).toBeUndefined();
    expect(
      assess(
        runs,
        3,
        report()
          .split("\n")
          .map((line) => "  " + line)
          .join("\r\n"),
      ).eligible,
    ).toBe(true);
    expect(assessIssueEvidence(report() + "\n" + report(), [], []).blocker).toBe(
      "evidence_missing",
    );
    expect(assessIssueEvidence("```t3-evidence\n{broken}\n```", [], []).blocker).toBe(
      "evidence_missing",
    );
    expect(assess(runs, 3, report(), []).blocker).toBe("evidence_missing");
    expect(assess(runs, 3, report({ blocked: "device mismatch" })).blocker).toBe(
      "evidence_conflict",
    );
    expect(
      assess(
        runs,
        3,
        report({
          observations: [observations[0]!, { ...observations[1]!, anchor: "2026-01-03T08:42:19Z" }],
        }),
      ).blocker,
    ).toBe("evidence_conflict");
  });

  it("allows formatting on one final review verdict but never an ambiguous or negative verdict", () => {
    for (const line of ["【审查通过】", "**【审查通过】**。", "### 【审查通过】", "`【审查通过】`"])
      expect(assessCrossReview("检查完成\n" + line)).toBeUndefined();
    for (const report of [
      null,
      "",
      "没有【审查通过】",
      "【审查通过】\n有风险",
      "【审查通过】\n【审查通过】",
    ])
      expect(assessCrossReview(report)).toBe("review_unavailable");
    for (const report of [
      "【需人工复核】",
      "【审查未通过】\n【审查通过】",
      "审查结论：不通过\n**【审查通过】**",
      "【需人工复核】\n**【审查通过】**",
      "【不通过】\n【审查通过】",
      "### **审查结论：** 不通过\n【审查通过】",
      "- **需人工复核**。\n【审查通过】",
    ])
      expect(assessCrossReview(report)).toBe("review_rejected");
  });

  it("requires a repair between the failing and passing runs and a passing normal path", () => {
    expect(assess()).toMatchObject({
      score: 10,
      eligible: true,
      commandIds: [before.id, after.id, normal.id],
    });
    for (const edit of [-1, 1, 4, 6]) expect(assess(runs, edit).eligible).toBe(false);
    expect(assess(runs.filter((c) => c !== before)).eligible).toBe(false);
    expect(assess(runs.filter((c) => c !== normal)).eligible).toBe(false);
    expect(assess([...runs, command(7, facts.normal, 1, "regression")])).toMatchObject({
      eligible: false,
      commandIds: [before.id, after.id, TurnItemId.make("command-7")],
    });
    expect(assess([...runs, command(8, facts.reproduction, 1, facts.failureSignal)]).eligible).toBe(
      false,
    );
    expect(
      assess(runs.map((c) => (c === before ? { ...c, output: "missing runner" } : c))).eligible,
    ).toBe(false);
  });
  it("requires content from the log and a view of the media used in the report", () => {
    for (const read of [
      command(0, "wc -c /evidence/application.log", 0, "913 /evidence/application.log"),
      command(0, "cat /evidence/application.log.old", 0, reads.output),
      command(0, "unzip -l /evidence/application.log", 0, reads.output),
    ])
      expect(assess([read, ...runs.slice(1)])).toMatchObject({ eligible: false, blocked: true });
    expect(assess(runs, 3, report(), [])).toMatchObject({ eligible: false, blocked: true });
    expect(assess(runs, 3, report(), [{ path: "/tmp/frame.png", ordinal: 0 }]).blocked).toBe(true);
    const image = { ...sources[1]!, kind: "image" as const, path: "/tmp/view.png" };
    expect(
      assessIssueEvidence(report(), [sources[0]!, image], runs, 3, [
        { path: image.path, ordinal: 1 },
      ]).eligible,
    ).toBe(true);
    expect(assessIssueEvidence(report(), [sources[0]!, image], runs, 3, []).blocked).toBe(true);
    const timestampOnly = report({
      observations: [{ ...observations[0]!, event: "" }, observations[1]!],
    });
    expect(assess(runs, 3, timestampOnly)).toMatchObject({ score: 8, eligible: false });
    expect(
      assess(
        runs.filter((c) => c !== normal),
        3,
        timestampOnly,
      ),
    ).toMatchObject({ score: 7, eligible: false });
    expect(assessIssueEvidence("legacy report", [], [])).toMatchObject({
      blocked: false,
      eligible: false,
    });
  });
  it("requires the reported event and its anchor in the same log record", () => {
    const output = "2026-01-02T04:42:19Z RECORD_MISSING\n2026-01-02T08:42:19Z ordinary operation";
    expect(assess([{ ...reads, output }, ...runs.slice(1)])).toMatchObject({
      eligible: false,
      blocked: true,
    });
    const sequenced = report({
      observations: observations.map((item) => ({ ...item, anchor: "seq:open>refresh" })),
    });
    expect(assess(runs, 3, sequenced).eligible).toBe(false);
    expect(
      assess(
        [{ ...reads, output: "seq:open>refresh RECORD_MISSING" }, ...runs.slice(1)],
        3,
        sequenced,
      ).eligible,
    ).toBe(true);
  });
  it("credits each log only with records attributed to that file", () => {
    const second = { ...sources[0]!, id: "log-2", path: "/evidence/second.log" };
    const receipt = report({
      observations: [...observations, { ...observations[0]!, id: second.id }],
    });
    const judge = (read: typeof reads) =>
      assessIssueEvidence(receipt, [...sources, second], [read, ...runs.slice(1)], 3, views);
    const both = command(
      0,
      "rg -H RECORD_MISSING /evidence/application.log /evidence/second.log",
      0,
      `${sources[0]!.path}:${reads.output}`,
    );
    expect(judge(both)).toMatchObject({ eligible: false, blocked: true });
    expect(
      judge({ ...both, output: `${both.output}\n${second.path}:${reads.output}` }).eligible,
    ).toBe(true);
    expect(
      judge({
        ...both,
        input: both.input.replace("-H", "--no-filename"),
        output: `${both.output}\n${second.path}:${reads.output}`,
      }).blocked,
    ).toBe(true);
    for (const [input, output] of [
      [`rg -H RECORD_MISSING ${second.path} application.log`, `application.log:${reads.output}`],
      [`rg RECORD_MISSING ${second.path} application.log`, `application.log:${reads.output}`],
      [
        `rg --regexp=RECORD_MISSING application.log ${second.path}`,
        `application.log:${reads.output}`,
      ],
      [`grep -eRECORD_MISSING application.log ${second.path}`, `application.log:${reads.output}`],
      [`rg -fpatterns application.log ${second.path}`, `application.log:${reads.output}`],
      [`cat ${second.path} application.log`, reads.output],
      [`python3 parser.py ${second.path} application.log`, reads.output],
    ] as const) {
      const mixed = command(1, input, 0, output);
      expect(
        assessIssueEvidence(
          receipt,
          [...sources, second],
          [reads, mixed, ...runs.slice(1)],
          3,
          views,
        ).blocked,
      ).toBe(true);
    }
    for (const options of ["--regexp=RECORD_MISSING", "-e RECORD_MISSING", "-nF RECORD_MISSING"]) {
      const input = `rg ${options} ${second.path}`;
      expect(
        assessIssueEvidence(
          receipt,
          [...sources, second],
          [reads, command(1, input, 0, reads.output), ...runs.slice(1)],
          3,
          views,
        ).eligible,
      ).toBe(true);
    }
    for (const input of ["cat", "python3 parser.py"]) {
      expect(
        judge(
          command(0, `${input} /evidence/application.log /evidence/second.log`, 0, reads.output),
        ).blocked,
      ).toBe(true);
    }
  });
  it("aligns by elapsed time across minute boundaries and rejects inconsistent anchors", () => {
    const receipt = (anchor: string) =>
      report({
        observations: [
          { ...observations[0]!, anchor: "2026-01-02T08:42:59Z" },
          { ...observations[1]!, anchor },
        ],
      });
    const boundaryRuns = [
      { ...reads, output: "2026-01-02T08:42:59Z RECORD_MISSING" },
      ...runs.slice(1),
    ];
    expect(assess(boundaryRuns, 3, receipt("2026-01-02T16:43:01+08:00")).eligible).toBe(true);
    for (const anchor of ["00:17", "2026-01-02T08:44:00Z", "seq:a>b"]) {
      expect(assess(runs, 3, receipt(anchor)).blocked).toBe(true);
    }
    expect(assess(runs, 3, report({ blocked: "different device" })).blocked).toBe(true);
    expect(assess(runs, 3, report({ observations: observations.slice(1) })).blocked).toBe(true);
  });
});

describe("optional feedback log skills", () => {
  const plan = (stepsMarkdown: string, title = "", comments: string[] = []) =>
    feedbackLogPlan({
      title,
      stepsMarkdown,
      scopeName: "Example",
      moduleName: null,
      comments: comments.map((body) => ({
        id: "1",
        createdAt: "",
        action: "comment",
        actor: "",
        body,
      })),
    });
  it("keeps references scoped to their platform across old comments and duplicate IDs", () => {
    const request = plan("穿戴反馈编号 8123", "插件闪退", [
      "米家反馈日志 https://iot.mi.com/fe-op/personalCenter/feedback/5412",
      "米家反馈 ID 5412",
      "https://feedback.pt.xiaomi.com/#/detail?id=5412&token=secret",
    ]);
    expect([...request.ids.miot]).toEqual(["5412"]);
    expect([...request.ids.miwear]).toEqual(["8123", "5412"]);
    expect(feedbackSkillInstructions(request, [], "/private/logs")).not.toContain(
      "feedback-export",
    );
    const prompt = feedbackSkillInstructions(request, [], "/private/logs", ["8123", "9999"]);
    expect(prompt).toContain("8123");
    expect(prompt).not.toMatch(/5412|9999|platform-ops/);
    expect(prompt).toContain("$ym-miwear-ops:miwear-feedback-export ");
    expect(prompt).not.toContain("secret");
  });
  it("never authorizes a linked IoT ticket as a feedback ID", () => {
    const request = plan("https://iot.mi.com/fe-op/personalCenter/feedback/IOT-1278");
    expect([...request.tickets]).toEqual(["IOT-1278"]);
    expect(request.ids.miot.size).toBe(0);
    const prompt = feedbackSkillInstructions(request, [], "/private/logs");
    expect(prompt).not.toMatch(/1278|platform-ops|feedback-export/);
  });
  it("uses the updated feedback number without reviving a superseded one", () => {
    const updated = plan("反馈 ID 12", "小米运动健康", ["没有日志", "已补充反馈日志ID：39"]);
    expect([...updated.ids.miwear]).toEqual(["39"]);
    expect(plan("无需下载日志", "米家反馈 ID 39").count).toBe(0);
  });
  it("does not try either service for ambiguous IDs or missing logs", () => {
    const ambiguous = plan("反馈 ID 1234", "米家和小米运动健康");
    expect([...ambiguous.ids.unknown]).toEqual(["1234"]);
    expect(feedbackSkillInstructions(ambiguous, [], "/private/logs")).not.toContain("$ym-");
    for (const body of [
      "无反馈日志",
      "无需下载日志",
      "米家反馈日志见附件",
      "工单 #325，用户 ID 331",
    ]) {
      expect(feedbackSkillInstructions(plan(body, "米家插件"), [], "/private/logs")).toBe("");
    }
    expect(feedbackSkillInstructions(plan("无反馈日志", "反馈编号 322"), [], "/private/logs")).toBe(
      "",
    );
  });
  it("uses the analyzer for an attached RN log without requiring a platform or a download", () => {
    const instructions = feedbackSkillInstructions(
      plan("RN 插件日志见附件"),
      [sources[0]!],
      "/private/logs",
    );
    expect(instructions).toContain("$ym-rn-dev:ym-rn-log-analyzer ");
    expect(instructions).not.toMatch(/platform-ops|feedback-export/);
  });
});
