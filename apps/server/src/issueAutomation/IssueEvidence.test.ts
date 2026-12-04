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
const reads = command(1, "cat /evidence/application.log", 0, "08:42 RECORD_MISSING");
const before = command(2, facts.reproduction, 1, facts.failureSignal);
const after = command(3, facts.reproduction, 0, "pass");
const normal = command(4, facts.normal, 0, "pass");

describe("issue evidence release decisions", () => {
  it("credits the source actually read and both runs of the original reproduction", () => {
    const decision = assessIssueEvidence(report(), sources, [reads, before, after, normal]);
    expect(decision).toMatchObject({
      score: 10,
      eligible: true,
      commandIds: [before.id, after.id, normal.id],
    });
  });
  it("enforces the seven/eight boundary and vetoes a high score without the original failure", () => {
    const matchedWindow = report({
      observations: [{ ...observations[0]!, event: "" }, observations[1]!],
    });
    expect(assessIssueEvidence(matchedWindow, sources, [reads, before, after])).toMatchObject({
      score: 7,
      eligible: false,
    });
    expect(
      assessIssueEvidence(matchedWindow, sources, [reads, before, after, normal]),
    ).toMatchObject({ score: 8, eligible: true });
    expect(assessIssueEvidence(report(), sources, [reads, after, normal])).toMatchObject({
      score: 8,
      eligible: false,
    });
    expect(
      assessIssueEvidence(report(), sources, [
        reads,
        { ...before, output: "runner not installed" },
        after,
        normal,
      ]).eligible,
    ).toBe(false);
  });
  it("requires observations from this incident and does not reuse an unrelated or reversed run", () => {
    expect(
      assessIssueEvidence(report({ observations: observations.slice(0, 1) }), sources, [
        reads,
        before,
        after,
        normal,
      ]),
    ).toMatchObject({ blocked: true, eligible: false });
    expect(
      assessIssueEvidence(report({ blocked: "time mismatch" }), sources, [
        reads,
        before,
        after,
        normal,
      ]).eligible,
    ).toBe(false);
    expect(assessIssueEvidence(report(), sources, [before, after, normal]).eligible).toBe(false);
    expect(
      assessIssueEvidence(report(), sources, [reads, { ...before, ordinal: 5 }, after, normal])
        .eligible,
    ).toBe(false);
    for (const anchor of ["00:17", "2026-01-02T08:52:19Z"]) {
      expect(
        assessIssueEvidence(
          report({ observations: [observations[0]!, { ...observations[1]!, anchor }] }),
          sources,
          [reads, before, after, normal],
        ).blocked,
      ).toBe(true);
    }
    expect(assessIssueEvidence(report(), sources, [reads, before, after, normal], 4).eligible).toBe(
      false,
    );
    expect(assessIssueEvidence("legacy report", sources, []).blocked).toBe(true);
    expect(assessIssueEvidence("legacy report", [], [])).toMatchObject({
      score: 0,
      blocked: false,
      eligible: false,
    });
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
