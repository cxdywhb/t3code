import type { IssueAutomationWorkspaceSync } from "@t3tools/contracts";

export type RepairBlocker = NonNullable<IssueAutomationWorkspaceSync["blocker"]>;

// Only these descriptions may leave the workbench. Git and model output can include private data.
export const repairBlockerText = {
  report_missing: "修复轮次已结束，但没有可核实的最终报告",
  evidence_missing: "现场材料、读取记录或证据格式无法核实",
  evidence_conflict: "报告要求补证，或现场材料的时间和事件无法对齐",
  validation: "现场证据或原故障验证未达到准出标准",
  review_unavailable: "交叉审查未完成或缺少明确通过结论",
  review_rejected: "交叉审查要求人工复核",
  review_changed: "审查期间修复内容发生变化，需要重新验证",
  branch_changed: "目标分支或提交已改变",
  protected_branch: "目标为主分支或无法确定默认分支",
  conflict: "合并冲突需要人工复核",
  git_busy: "Git 正忙或有未完成的操作",
  git_error: "Git 同步失败，请查看任务详情",
  interrupted: "服务重启，修复尚未完成核验",
} satisfies Record<RepairBlocker, string>;

export function holdRepair(sync: IssueAutomationWorkspaceSync, blocker: RepairBlocker) {
  return {
    branch: sync.branch,
    base: sync.base,
    repair: sync.repair,
    status: "pending" as const,
    blocker,
    requiresConfirmation: true,
    confirmationHead: sync.base,
    message: `${repairBlockerText[blocker]}。请核对修复后确认同步，禅道状态将保持不变。`,
  };
}
