import type { IssueAutomationTask, RunId, ScopedThreadRef } from "@t3tools/contracts";

export function findReportTask(
  tasks: readonly IssueAutomationTask[],
  ref: ScopedThreadRef,
  runId: RunId | null,
  text: string,
) {
  // Retries can share a thread. Older records without a run ID must match the report itself.
  return tasks.find(
    (task) =>
      task.primaryThreadId === ref.threadId &&
      (task.primaryRunId === undefined || task.primaryRunId === runId) &&
      task.diagnosisReport?.trim() === text.trim(),
  );
}

function missingEvidence(report: string) {
  const json = /^```t3-evidence[ \t]*\r?\n([\s\S]*?)\n```[ \t]*\r?$/m.exec(report)?.[1];
  if (!json) return;
  try {
    const evidence: unknown = JSON.parse(json);
    if (
      evidence &&
      typeof evidence === "object" &&
      "blocked" in evidence &&
      typeof evidence.blocked === "string"
    )
      return evidence.blocked.trim();
  } catch {
    // A malformed receipt is still available in the original report.
  }
}

export function readIssueReport(report: string) {
  const sections = report.split(/^##[ \t]+/m);
  const section = (name: string) =>
    sections
      .findLast((part) => part.split("\n", 1)[0]?.trim() === name)
      ?.slice(name.length)
      .trim();
  const comment = section("禅道评论");
  const reason = /^问题原因[：:](.+)$/m.exec(comment ?? "")?.[1]?.trim();
  const solution = /^解决方案[：:](.+)$/m.exec(comment ?? "")?.[1]?.trim();
  const content = (name: string) =>
    section(name)
      ?.split(/^(?:```t3-|(?:\*\*)?执行依据)/m, 1)[0]
      ?.trim();
  const opening = (name: string) => content(name)?.split(/\n\s*\n/, 1)[0];
  return {
    reason: reason || opening("问题根因分析"),
    solution: solution || opening("修复方案与改动说明") || opening("修复报告"),
    verification: content("验证结果"),
    blocked: missingEvidence(report),
  };
}

export function issueReviewStep(task: IssueAutomationTask, blocked: string | undefined) {
  if (task.stage !== "needs_human") return null;
  const sync = task.workspaceSync;
  if (sync?.waitingOn) return "waiting";
  if (sync?.status === "committed" && (sync.commentAfterCommit || sync.resolveAfterCommit))
    return "writeBack";
  if (sync?.blocker === "git_error") return "syncFailed";
  if (
    sync?.blocker === "evidence_missing" ||
    sync?.blocker === "evidence_conflict" ||
    (!sync && (blocked || task.steps.at(-1)?.message.startsWith("待补证")))
  )
    return "evidence";
  if (sync?.status === "pending" && !sync.blocker) return "commit";
  if (task.lastError && task.steps.some((step) => step.stage === "writing_back"))
    return "writeBack";
  return "review";
}
