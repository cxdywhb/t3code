import {
  issueAutomationRepairPreviewRange,
  type IssueAutomationWorkspaceSync,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useDiffPanelStore } from "~/diffPanelStore";
import { useRightPanelStore } from "~/rightPanelStore";

export function openRepairDiff(ref: ScopedThreadRef, sync: IssueAutomationWorkspaceSync) {
  useDiffPanelStore
    .getState()
    .selectCommit(ref, sync.repair, null, issueAutomationRepairPreviewRange(sync));
  useRightPanelStore.getState().open(ref, "diff");
}
