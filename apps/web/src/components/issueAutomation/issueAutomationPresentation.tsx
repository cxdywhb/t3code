import type {
  IssueAutomationActionMode,
  IssueAutomationStage,
  IssueAutomationTask,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import {
  CheckCircle2Icon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDotIcon,
  CircleSlashIcon,
  PauseIcon,
  XCircleIcon,
} from "lucide-react";

import { cn } from "~/lib/utils";
import { Badge } from "../ui/badge";
import { Spinner } from "../ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export function cleanIssueText(input: string): string {
  return input
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;/gi, "'")
    .replace(/&amp;/gi, "&");
}

const ISSUE_STEP_HEADING =
  /^(?:\*\*\s*)?【(前置条件|复现步骤|重现步骤|预期结果|实测结果|实际结果|复现概率|概率)】(?:\s*\*\*)?$/;

export function formatIssueSteps(markdown: string): string {
  if (!markdown.includes("【")) return markdown;

  // ZenTao's rich text indentation can turn whole sections into Markdown code blocks.
  let inSection = false;
  let fence = "";
  return markdown
    .split("\n")
    .map((line, index, lines) => {
      const text = line.trim();
      const marker = /^`{3,}|^~{3,}/.exec(text)?.[0];
      if (fence) {
        if (marker === text && marker.startsWith(fence)) fence = "";
        return line;
      }
      if (marker) {
        fence = marker;
        return line;
      }

      const heading = ISSUE_STEP_HEADING.exec(text);
      if (heading) {
        inSection = true;
        const before = lines[index - 1]?.trim() ? "\n" : "";
        const after = lines[index + 1]?.trim() ? "\n" : "";
        return `${before}**【${heading[1]}】**${after}`;
      }
      // Leave existing Markdown lists and their nested content alone.
      if (/^ {0,3}(?:(?:#{1,6}|[-+*]|\d{1,9}[.)])\s|(?:\*\*)?【)/.test(line)) inSection = false;
      if (!inSection) return line;
      return line
        .replace(/^\s+(?=\p{Script=Han}|\d{1,9}[.)]\s)/u, "")
        .replace(/^\s*(\d{1,9})(?:[、．）]|[.)](?=\p{Script=Han}))\s*/u, "$1. ");
    })
    .join("\n");
}

export function formatIssueNumber(displayKey: string, fallbackKey?: string): string {
  const normalized = displayKey.replace(/^bug\s+/i, "").trim();
  if (normalized.length > 0) {
    return normalized.startsWith("#") ? normalized : `#${normalized}`;
  }
  return fallbackKey ? `#${fallbackKey}` : "";
}

export function isStageActive(stage: IssueAutomationStage) {
  return (
    stage === "queued" ||
    stage === "enriching" ||
    stage === "routing" ||
    stage === "diagnosing" ||
    stage === "resuming" ||
    stage === "reviewing" ||
    stage === "writing_back" ||
    stage === "cancelling" ||
    stage === "pausing"
  );
}

export function isTaskCancellable(task: IssueAutomationTask): boolean {
  return (
    task.stage === "paused" ||
    (task.stage === "needs_human" &&
      (task.repairOfTaskId !== undefined ||
        task.workspaceSync?.status === "pending" ||
        task.workspaceSync?.resolveAfterCommit === true ||
        task.workspaceSync?.commentAfterCommit === true)) ||
    (isStageActive(task.stage) &&
      task.stage !== "pausing" &&
      (task.stage !== "cancelling" || task.lastError !== null))
  );
}

export function stageStepIndex(stage: IssueAutomationStage): number {
  switch (stage) {
    case "queued":
      return 0;
    case "enriching":
      return 1;
    case "routing":
      return 2;
    case "diagnosing":
    case "resuming":
      return 3;
    case "reviewing":
      return 4;
    case "writing_back":
      return 5;
    case "completed":
    case "needs_human":
      return 6;
    case "failed":
    case "cancelling":
    case "pausing":
    case "paused":
    case "cancelled":
      return -1;
  }
}

export function RemoteIssueStatusGlyph({
  status,
  statusLabel,
  className,
}: {
  readonly status: string;
  readonly statusLabel: string;
  readonly className?: string;
}) {
  const normalized = status.toLowerCase();
  const resolved = normalized === "resolved";
  const closed = normalized === "closed";
  const Icon = resolved ? CircleCheckIcon : closed ? CircleSlashIcon : CircleDotIcon;
  const toneClass = closed
    ? "text-muted-foreground"
    : resolved
      ? "text-accent-foreground"
      : "text-primary";

  return (
    <Tooltip>
      <TooltipTrigger render={<span className="inline-flex shrink-0" />}>
        <Icon
          role="img"
          aria-label={statusLabel}
          className={cn("size-4 shrink-0", toneClass, className)}
        />
      </TooltipTrigger>
      <TooltipPopup>{statusLabel}</TooltipPopup>
    </Tooltip>
  );
}

export function TaskStageGlyph({
  stage,
  className,
}: {
  readonly stage: IssueAutomationStage;
  readonly className?: string;
}) {
  if (isStageActive(stage)) {
    return (
      <span className="inline-flex shrink-0 text-info">
        <Spinner size="md" className={cn("shrink-0", className)} />
      </span>
    );
  }
  if (stage === "completed") {
    return (
      <CheckCircle2Icon aria-hidden className={cn("size-4 shrink-0 text-success", className)} />
    );
  }
  if (stage === "needs_human") {
    return (
      <CircleAlertIcon aria-hidden className={cn("size-4 shrink-0 text-warning", className)} />
    );
  }
  if (stage === "failed") {
    return (
      <XCircleIcon aria-hidden className={cn("size-4 shrink-0 text-destructive", className)} />
    );
  }
  if (stage === "paused") {
    return (
      <PauseIcon aria-hidden className={cn("size-4 shrink-0 text-muted-foreground", className)} />
    );
  }
  return (
    <CircleSlashIcon
      aria-hidden
      className={cn("size-4 shrink-0 text-muted-foreground", className)}
    />
  );
}

export function WorkspaceSyncBadge({ task }: { readonly task: IssueAutomationTask }) {
  const sync = task.workspaceSync;
  if (!sync) {
    if (task.execution?.repairPreparation === "no_changes")
      return (
        <Badge variant="outline" size="sm">
          <T>No code changes</T>
        </Badge>
      );
    if (task.execution?.repairPreparation === "failed")
      return (
        <Badge variant="error" size="sm">
          <T>Commit failed</T>
        </Badge>
      );
    return null;
  }
  if (sync.status === "committed")
    return (
      <Badge variant="success" size="sm">
        <T>Code synced</T>
      </Badge>
    );
  if (task.stage === "needs_human") {
    if (sync.waitingOn)
      return (
        <Badge variant="info" size="sm">
          <T>Sync pending</T>
        </Badge>
      );
    if (sync.blocker === "git_error")
      return (
        <Badge variant="error" size="sm">
          <T>Sync failed</T>
        </Badge>
      );
    return (
      <Badge variant="warning" size="sm">
        <T>Sync needs approval</T>
      </Badge>
    );
  }
  return (
    <Badge variant="outline" size="sm">
      <T>Repair saved</T>
    </Badge>
  );
}

export function StageBadge({
  stage,
  size = "sm",
  task,
}: {
  readonly stage: IssueAutomationStage;
  readonly size?: "sm" | "default";
  readonly task?: IssueAutomationTask;
}) {
  if (task?.repairOfTaskId !== undefined && isStageActive(stage) && stage !== "cancelling") {
    return (
      <Badge variant="info" size={size}>
        <T>Repair in progress</T>
      </Badge>
    );
  }
  switch (stage) {
    case "queued":
      return (
        <Badge variant="outline" size={size}>
          <T>Queued</T>
        </Badge>
      );
    case "enriching":
      return (
        <Badge variant="info" size={size}>
          <span
            aria-hidden
            className="size-1.5 rounded-full bg-info motion-safe:animate-status-pulse"
          />
          <T>Fetching context</T>
        </Badge>
      );
    case "routing":
      return (
        <Badge variant="info" size={size}>
          <span
            aria-hidden
            className="size-1.5 rounded-full bg-info motion-safe:animate-status-pulse"
          />
          <T>Routing repo</T>
        </Badge>
      );
    case "diagnosing":
    case "resuming":
      return (
        <Badge variant="info" size={size}>
          <span
            aria-hidden
            className="size-1.5 rounded-full bg-info motion-safe:animate-status-pulse"
          />
          <T>Diagnosing</T>
        </Badge>
      );
    case "reviewing":
      return (
        <Badge variant="info" size={size}>
          <span
            aria-hidden
            className="size-1.5 rounded-full bg-info motion-safe:animate-status-pulse"
          />
          <T>Cross-review</T>
        </Badge>
      );
    case "writing_back":
      return (
        <Badge variant="info" size={size}>
          <span
            aria-hidden
            className="size-1.5 rounded-full bg-info motion-safe:animate-status-pulse"
          />
          <T>Syncing</T>
        </Badge>
      );
    case "completed":
      return (
        <Badge variant="success" size={size}>
          {task?.repairConfirmedAt ? (
            <T>Repair confirmed</T>
          ) : task?.actionMode === "diagnose_only" &&
            task.steps.at(-1)?.localReview !== "complete" ? (
            <T>Diagnosis complete</T>
          ) : (
            <T>Completed</T>
          )}
        </Badge>
      );
    case "needs_human":
      if (task?.workspaceSync?.waitingOn)
        return (
          <Badge variant="info" size={size}>
            <T>Waiting</T>
          </Badge>
        );
      return (
        <Badge variant="warning" size={size}>
          {task?.repairOfTaskId !== undefined ? <T>Repair awaiting review</T> : <T>Needs review</T>}
        </Badge>
      );
    case "failed":
      return (
        <Badge variant="error" size={size}>
          <T>Failed</T>
        </Badge>
      );
    case "cancelled":
      return (
        <Badge variant="outline" size={size}>
          <T>Cancelled</T>
        </Badge>
      );
    case "cancelling":
      return (
        <Badge variant="warning" size={size}>
          <T>Cancelling</T>
        </Badge>
      );
    case "pausing":
      return (
        <Badge variant="warning" size={size}>
          <T context="run status">Stopping</T>
        </Badge>
      );
    case "paused":
      return (
        <Badge variant="outline" size={size}>
          <T context="run status">Paused</T>
        </Badge>
      );
  }
}

export function SeverityIndicator({ severity }: { readonly severity: number | null }) {
  if (severity === null) return null;
  if (severity <= 1) {
    return (
      <Badge variant="error" size="sm">
        <span className="font-mono tabular-nums">S{severity}</span>
      </Badge>
    );
  }
  if (severity === 2) {
    return (
      <Badge variant="warning" size="sm">
        <span className="font-mono tabular-nums">S{severity}</span>
      </Badge>
    );
  }
  return (
    <Badge variant="outline" size="sm">
      <span className="font-mono text-muted-foreground tabular-nums">S{severity}</span>
    </Badge>
  );
}

export function useActionModeLabel() {
  const gt = useGT();
  return (mode: IssueAutomationActionMode): string => {
    switch (mode) {
      case "diagnose_only":
        return gt`Diagnose the root cause only`;
      case "fix_worktree_review":
        return gt`Fix in an isolated worktree`;
      case "auto_resolve":
        return gt`Fix in an isolated worktree and mark as resolved`;
    }
  };
}
