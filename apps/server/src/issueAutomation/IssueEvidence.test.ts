import { TurnItemId } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import { assessIssueEvidence, evidenceRequest } from "./IssueEvidence.ts";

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
  it("discovers the original feedback link even in an older comment and deduplicates references", () => {
    expect(
      evidenceRequest({ title: "反馈编号 322", stepsMarkdown: "无反馈日志", comments: [] }),
    ).toEqual({ feedbackIds: [], feedback: false, logMentioned: false });
    const comment = {
      id: "1",
      createdAt: "",
      action: "comment",
      actor: "",
      body: "米家反馈日志 https://iot.mi.com/fe-op/personalCenter/feedback/IOT-5412",
    };
    expect(
      evidenceRequest({ title: "反馈编号 5412", stepsMarkdown: "日志见附件", comments: [comment] }),
    ).toEqual({ feedbackIds: ["5412"], feedback: true, logMentioned: true });
    expect(
      evidenceRequest({ title: "offline", stepsMarkdown: "没有日志附件", comments: [] })
        .logMentioned,
    ).toBe(false);
  });
});
