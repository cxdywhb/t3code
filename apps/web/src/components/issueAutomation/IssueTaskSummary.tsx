import type { IssueAutomationTask, RunId, ScopedThreadRef } from "@t3tools/contracts";
import { formatIssueAutomationWriteBackComment } from "@t3tools/shared/issueAutomationWriteBack";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { ChevronRightIcon, FileDiffIcon } from "lucide-react";
import { use, type ReactNode } from "react";
import { TimelineRowCtx } from "../chat/timelineRowContext";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { issueAutomationEnvironment, useIssueAutomationLiveState } from "~/state/issueAutomation";
import { useEnvironmentQuery } from "~/state/query";
import ChatMarkdown from "../ChatMarkdown";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { StageBadge, TaskStageGlyph, WorkspaceSyncBadge } from "./issueAutomationPresentation";
import { findReportTask, issueReviewStep, readIssueReport } from "./issueTaskSummary.logic";
import { IssueTaskActions } from "./IssueTaskActions";
import { openRepairDiff } from "./openRepairDiff";

export function IssueTaskSummary({
  threadRef,
  runId,
  issueDisplayKey,
  text,
  children,
}: {
  threadRef: ScopedThreadRef;
  runId: RunId | null;
  issueDisplayKey: string | undefined;
  text: string;
  children: ReactNode;
}) {
  const { environmentId } = threadRef;
  const { snapshot } = useIssueAutomationLiveState(environmentId);
  const current = findReportTask(snapshot.tasks, threadRef, runId, text);
  const history = useEnvironmentQuery(
    !current && issueDisplayKey && snapshot.supportsHistoryQuery && snapshot.tasks.length >= 1000
      ? issueAutomationEnvironment.history({
          environmentId,
          input: {
            filter: { keyword: issueDisplayKey, page: { index: 0, stages: [] } },
            revision: snapshot.tasks[0]?.updatedAt ?? "",
          },
        })
      : null,
  );
  const task = current ?? findReportTask(history.data?.tasks ?? [], threadRef, runId, text);
  if (!task) return children;
  return (
    <TaskReport task={task} text={text} threadRef={threadRef}>
      {children}
    </TaskReport>
  );
}

function ReportSection({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Collapsible>
      <CollapsibleTrigger className="group flex w-full items-center gap-1.5 py-2 text-xs font-medium text-muted-foreground hover:text-foreground">
        <ChevronRightIcon className="size-3.5 group-data-[panel-open]:rotate-90" />
        {label}
      </CollapsibleTrigger>
      <CollapsiblePanel animate={false}>
        <div className="pb-3">{children}</div>
      </CollapsiblePanel>
    </Collapsible>
  );
}

function ReportFact({ label, text }: { label: string; text: string | undefined }) {
  const { markdownCwd, threadRef } = use(TimelineRowCtx);
  const gt = useGT();
  return (
    <>
      <dt className="font-medium">{label}</dt>
      <dd className="mb-1 min-w-0 last:mb-0 @sm:mb-0">
        {text ? (
          <ChatMarkdown
            text={text}
            cwd={markdownCwd}
            threadRef={threadRef ?? undefined}
            lineBreaks
          />
        ) : (
          gt`Not recorded`
        )}
      </dd>
    </>
  );
}

function TaskReport({
  task,
  threadRef,
  text,
  children,
}: {
  task: IssueAutomationTask;
  threadRef: ScopedThreadRef;
  text: string;
  children: ReactNode;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const primary = usePrimaryEnvironmentId();
  const openTask = () =>
    void navigate({
      to: "/issue-automation",
      search: { task: task.id, issue: task.displayKey },
    });
  const report = readIssueReport(text);
  const sync = task.workspaceSync;
  const preview =
    sync?.resolutionThreadId && sync.resolutionThreadId !== threadRef.threadId ? undefined : sync;
  const step = issueReviewStep(task, report.blocked);
  const diagnosis = task.actionMode === "diagnose_only";
  const instructions = {
    evidence: gt`More evidence needed`,
    commit: gt`Review the changes before committing`,
    waiting: gt`Waiting for code sync`,
    syncFailed: gt`Code sync failed. Review the error before retrying.`,
    writeBack: gt`ZenTao sync failed. Check the task before retrying.`,
    review: gt`Review the report and next steps`,
  };
  const last = task.steps.at(-1);
  const note = last?.localReview
    ? last.message
    : step === "evidence" && report.blocked
      ? report.blocked
      : task.lastError || (step ? sync?.message || task.steps.at(-1)?.message : null);
  const unknown = gt`Not recorded`;
  const notSynced = gt`Not synced`;
  const synced = gt`Synced`;
  return (
    <section className="@container my-2 min-w-0 rounded-xl border border-border/70 bg-card/40 text-sm leading-relaxed [overflow-wrap:anywhere]">
      <div className="space-y-3 p-3 sm:p-4">
        <div className="flex flex-wrap items-center gap-2">
          <TaskStageGlyph stage={task.stage} />
          <span className="font-medium">{task.displayKey}</span>
          <StageBadge stage={task.stage} task={task} size="default" />
          {primary === threadRef.environmentId && step !== "commit" ? (
            <div className="ms-auto">
              <Button size="xs" variant="ghost" onClick={openTask}>
                {gt`Open task`}
              </Button>
            </div>
          ) : null}
          {sync || task.execution?.repairPreparation ? <WorkspaceSyncBadge task={task} /> : null}
          {sync ? (
            <code className="min-w-0 text-xs text-muted-foreground">{sync.branch}</code>
          ) : null}
        </div>
        <div className="font-medium">{task.issueTitle}</div>
        {step || note ? (
          <div
            className={step ? "space-y-1 border-s-2 border-warning ps-3" : "text-muted-foreground"}
          >
            {step ? <p className="font-medium">{instructions[step]}</p> : null}
            {note ? <p className="whitespace-pre-wrap text-muted-foreground">{note}</p> : null}
          </div>
        ) : null}
        <dl className="grid grid-cols-1 gap-x-4 gap-y-1 @sm:grid-cols-[auto_minmax(0,1fr)] @sm:gap-y-2">
          <ReportFact label={gt`Root cause`} text={report.reason} />
          <ReportFact
            label={
              diagnosis || report.solution?.startsWith("建议")
                ? gt`Suggested fix`
                : gt`Repair details`
            }
            text={report.solution}
          />
          <ReportFact label={gt`Verification`} text={report.verification} />
        </dl>
        <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
          {!sync && !task.execution?.repairPreparation ? (
            <span>
              <T>Code sync</T> · {diagnosis ? gt`Diagnosis only` : unknown}
            </span>
          ) : null}
          <span>
            <T>ZenTao comment</T> · {task.commentSyncedAt ? synced : notSynced}
          </span>
          <span>
            <T>ZenTao status</T> · {task.stateSyncedAt ? synced : notSynced}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <IssueTaskActions
            key={task.updatedAt}
            environmentId={threadRef.environmentId}
            task={task}
          />
          {preview ? (
            <Button size="xs" variant="outline" onClick={() => openRepairDiff(threadRef, preview)}>
              <FileDiffIcon />
              <T>Review changes</T>
            </Button>
          ) : null}
          {primary === threadRef.environmentId && step === "commit" ? (
            <Button size="xs" variant="default" onClick={openTask}>
              {gt`Review commit`}
            </Button>
          ) : null}
        </div>
      </div>
      <div className="divide-y divide-border/60 border-t border-border/60 px-3 sm:px-4">
        <ReportSection label={gt`Full report`}>{children}</ReportSection>
        <ReportSection label={gt`ZenTao comment preview`}>
          <p className="whitespace-pre-wrap">{formatIssueAutomationWriteBackComment(text)}</p>
        </ReportSection>
      </div>
    </section>
  );
}
