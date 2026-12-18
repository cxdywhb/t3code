import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  canReviewIssueTask,
  type EnvironmentId,
  type IssueAutomationTask,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { createContext, use, useState } from "react";
import { useEnvironment, usePrimaryEnvironmentId } from "~/state/environments";
import { issueAutomationEnvironment, useIssueAutomationLiveState } from "~/state/issueAutomation";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { toastManager } from "../ui/toast";
import { isTaskCancellable, StageBadge } from "./issueAutomationPresentation";
import { issueReviewStep, readIssueReport } from "./issueTaskSummary.logic";

export const IssueConversation = createContext<{
  task: IssueAutomationTask | undefined;
  resume: (task: IssueAutomationTask) => void;
} | null>(null);

export function useIssueConversation(
  ref: ScopedThreadRef | null,
  enabled: boolean,
  focus: () => void,
) {
  const gt = useGT();
  const env = ref?.environmentId ?? null;
  const allowed = useAtomValue(issueAutomationEnvironment.reviewTask.permissionAtom(env));
  const [choice, setChoice] = useState<{
    taskId: string;
    threadId: string;
    active: boolean;
  } | null>(null);
  const { snapshot } = useIssueAutomationLiveState(
    env,
    !!ref && allowed && (enabled || choice?.threadId === ref.threadId),
  );
  // Updating an older report changes its position in the snapshot, not the owner of the next turn.
  const task = snapshot.tasks.reduce<IssueAutomationTask | undefined>(
    (latest, candidate) =>
      candidate.primaryThreadId === ref?.threadId &&
      (!latest || candidate.createdAt > latest.createdAt)
        ? candidate
        : latest,
    undefined,
  );
  const conversation = {
    task,
    resume: (selected: IssueAutomationTask) => {
      if (ref && selected.primaryThreadId === ref.threadId) {
        setChoice({ taskId: selected.id, threadId: ref.threadId, active: true });
        focus();
      }
    },
  };
  if (!task || !ref) return { conversation };
  const canContinue =
    canReviewIssueTask(task) &&
    task.primaryRunId &&
    task.targetProjectId &&
    !task.execution?.repairTarget;
  const active =
    canContinue &&
    (choice?.taskId === task.id
      ? choice.active
      : issueReviewStep(task, readIssueReport(task.diagnosisReport ?? "").blocked) === "evidence");
  const busy = !task.completedAt && task.stage !== "needs_human";
  const interrupted =
    (task.stage === "failed" || task.stage === "cancelled" || task.stage === "needs_human") &&
    (!task.diagnosisReport || !!task.lastError);
  return {
    conversation,
    followUp: active ? task : undefined,
    banner:
      active || busy || interrupted ? (
        <div className="mb-2 flex flex-wrap items-center gap-2 px-2 text-xs text-muted-foreground">
          <span>{task.displayKey}</span>
          {active ? (
            <>
              <span>{gt`Send evidence to continue this diagnosis`}</span>
              <Button
                size="xs"
                variant="ghost"
                onClick={() =>
                  setChoice({ taskId: task.id, threadId: ref.threadId, active: false })
                }
              >{gt`Switch to chat`}</Button>
            </>
          ) : (
            <>
              <StageBadge task={task} stage={task.stage} />
              <IssueTaskActions environmentId={ref.environmentId} task={task} compact />
            </>
          )}
        </div>
      ) : null,
  };
}

type Action = "complete" | "stop" | "retry" | "repair";

export function IssueTaskActions({
  environmentId,
  task,
  compact = false,
  inspector = false,
}: {
  environmentId: EnvironmentId;
  task: IssueAutomationTask;
  compact?: boolean;
  inspector?: boolean;
}) {
  const gt = useGT();
  const conversation = use(IssueConversation);
  const navigate = useNavigate();
  const primary = usePrimaryEnvironmentId();
  const capabilities = useEnvironment(environmentId)?.serverConfig?.environment.capabilities;
  const allowed = useAtomValue(issueAutomationEnvironment.reviewTask.permissionAtom(environmentId));
  const canAnalyze = useAtomValue(
    issueAutomationEnvironment.analyzeIssues.permissionAtom(environmentId),
  );
  const review = useAtomCommand(issueAutomationEnvironment.reviewTask, { reportFailure: false });
  const analyze = useAtomCommand(issueAutomationEnvironment.analyzeIssues, {
    reportFailure: false,
  });
  const cancel = useAtomCommand(issueAutomationEnvironment.cancelTask, { reportFailure: false });
  const [action, setAction] = useState<Action | null>(null);
  const [sending, setSending] = useState(false);
  if (!allowed || !capabilities?.issueAutomationTaskReview) return null;
  const local = canReviewIssueTask(task);
  const instanceKey = task.execution?.instanceKey ?? task.historicalInstanceKey;
  const canRetry =
    canAnalyze &&
    !task.workspaceSync &&
    !task.repairOfTaskId &&
    (local || task.stage === "completed" || task.stage === "failed" || task.stage === "cancelled");
  const canRepair =
    canAnalyze &&
    !inspector &&
    capabilities.issueAutomationRepair &&
    task.stage === "completed" &&
    task.actionMode === "diagnose_only" &&
    task.diagnosisReport &&
    task.targetProjectId;
  const labels = {
    complete: gt`Mark complete`,
    stop: gt`Stop task`,
    retry: gt`Run diagnosis again`,
    repair: gt`Start repair`,
  };
  const descriptions = {
    complete: gt`Only this task will be marked complete. No code will be committed and ZenTao will not change.`,
    stop: gt`Stop this task and keep its conversation, report and existing changes?`,
    retry: gt`Fetch the latest issue from ZenTao and start a new diagnosis. This record will be kept.`,
    repair: gt`Start a repair in a separate worktree using this diagnosis?`,
  };
  const submit = async (kind: Action) => {
    if (sending) return;
    setSending(true);
    const result =
      kind === "retry" || kind === "repair"
        ? await analyze({
            environmentId,
            input: {
              connectorId: task.connectorId,
              scopeId: task.scopeId,
              scopeName: task.scopeName,
              issueKeys: [task.issueKey],
              ...(instanceKey ? { instanceKey } : {}),
              ...(task.profileId ? { profileId: task.profileId } : {}),
              ...(kind === "repair"
                ? { repairFromTaskId: task.id }
                : {
                    ...(task.targetProjectId
                      ? {
                          overrideRepositories: {
                            primaryProjectId: task.targetProjectId,
                            linkedProjectIds: task.referenceProjectIds,
                            moduleMappings: [],
                          },
                        }
                      : {}),
                    overridePolicy: {
                      actionMode: "diagnose_only",
                      autoWriteComment: false,
                      baseBranch: null,
                      customPromptInstructions: null,
                    },
                  }),
            },
          })
        : kind === "stop" && !local
          ? await cancel({ environmentId, input: { taskId: task.id } })
          : await review({
              environmentId,
              input: { taskId: task.id, updatedAt: task.updatedAt, action: { kind } },
            });
    setSending(false);
    setAction(null);
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not update task`,
        description: error instanceof Error ? error.message : undefined,
      });
    } else if (result.value) {
      const next = result.value.tasks[0];
      if (!next)
        toastManager.add({
          type: "warning",
          title: gt`Another task is already running for this issue.`,
        });
      else if (primary === environmentId)
        void navigate({
          to: "/issue-automation",
          search: { task: next.id, issue: next.displayKey },
        });
      else toastManager.add({ type: "success", title: gt`Task started` });
    }
  };
  const resume =
    !inspector &&
    local &&
    conversation &&
    (!conversation.task || conversation.task.id === task.id) &&
    task.primaryRunId &&
    !task.execution?.repairTarget &&
    task.targetProjectId
      ? () => conversation.resume(task)
      : undefined;
  const evidence =
    issueReviewStep(task, readIssueReport(task.diagnosisReport ?? "").blocked) === "evidence";
  return (
    <>
      {resume && (
        <Button
          size="xs"
          variant={evidence ? "default" : "outline"}
          onClick={resume}
        >{gt`Continue working`}</Button>
      )}
      {local && (
        <Button
          size="xs"
          variant={resume && evidence ? "outline" : "default"}
          onClick={() => setAction("complete")}
        >
          {labels.complete}
        </Button>
      )}
      {canRepair && (
        <Button size="xs" onClick={() => setAction("repair")}>
          {labels.repair}
        </Button>
      )}
      {canRetry && (
        <Button size="xs" variant="outline" onClick={() => setAction("retry")}>
          {labels.retry}
        </Button>
      )}
      {compact && primary === environmentId && (
        <Button
          size="xs"
          variant="outline"
          onClick={() =>
            void navigate({
              to: "/issue-automation",
              search: { task: task.id, issue: task.displayKey },
            })
          }
        >{gt`Open task`}</Button>
      )}
      {(local || (!inspector && task.stage !== "writing_back" && isTaskCancellable(task))) && (
        <Button size="xs" variant="ghost-destructive" onClick={() => setAction("stop")}>
          {labels.stop}
        </Button>
      )}
      {action && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !sending) setAction(null);
          }}
        >
          <DialogPopup>
            <DialogHeader>
              <DialogTitle>
                {task.displayKey} · {labels[action]}
              </DialogTitle>
              <DialogDescription>{descriptions[action]}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button
                variant="outline"
                disabled={sending}
                onClick={() => setAction(null)}
              >{gt`Cancel`}</Button>
              <Button
                disabled={sending}
                variant={action === "stop" ? "destructive" : "default"}
                onClick={() => void submit(action)}
              >
                {labels[action]}
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      )}
    </>
  );
}
