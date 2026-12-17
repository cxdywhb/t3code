import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Migrator from "effect/sql/Migrator";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as DatabaseMigrationProgress from "./DatabaseMigrationProgress.ts";
import {
  DATABASE_MIGRATIONS_FINISHED_MESSAGE,
  DATABASE_MIGRATIONS_STARTED_MESSAGE,
  formatDatabaseMigrationProgress,
} from "@t3tools/shared/databaseMigrationLog";
import {
  reconciledV2PreviewHistory,
  reconcileV2PreviewMigration,
} from "./reconcileV2PreviewMigration.ts";

const migrationEntries = [
  [1, "OrchestrationEvents", () => import("./Migrations/001_OrchestrationEvents.ts")],
  [
    2,
    "OrchestrationCommandReceipts",
    () => import("./Migrations/002_OrchestrationCommandReceipts.ts"),
  ],
  [3, "CheckpointDiffBlobs", () => import("./Migrations/003_CheckpointDiffBlobs.ts")],
  [4, "ProviderSessionRuntime", () => import("./Migrations/004_ProviderSessionRuntime.ts")],
  [5, "Projections", () => import("./Migrations/005_Projections.ts")],
  [
    6,
    "ProjectionThreadSessionRuntimeModeColumns",
    () => import("./Migrations/006_ProjectionThreadSessionRuntimeModeColumns.ts"),
  ],
  [
    7,
    "ProjectionThreadMessageAttachments",
    () => import("./Migrations/007_ProjectionThreadMessageAttachments.ts"),
  ],
  [
    8,
    "ProjectionThreadActivitySequence",
    () => import("./Migrations/008_ProjectionThreadActivitySequence.ts"),
  ],
  [9, "ProviderSessionRuntimeMode", () => import("./Migrations/009_ProviderSessionRuntimeMode.ts")],
  [
    10,
    "ProjectionThreadsRuntimeMode",
    () => import("./Migrations/010_ProjectionThreadsRuntimeMode.ts"),
  ],
  [
    11,
    "OrchestrationThreadCreatedRuntimeMode",
    () => import("./Migrations/011_OrchestrationThreadCreatedRuntimeMode.ts"),
  ],
  [
    12,
    "ProjectionThreadsInteractionMode",
    () => import("./Migrations/012_ProjectionThreadsInteractionMode.ts"),
  ],
  [
    13,
    "ProjectionThreadProposedPlans",
    () => import("./Migrations/013_ProjectionThreadProposedPlans.ts"),
  ],
  [
    14,
    "ProjectionThreadProposedPlanImplementation",
    () => import("./Migrations/014_ProjectionThreadProposedPlanImplementation.ts"),
  ],
  [
    15,
    "ProjectionTurnsSourceProposedPlan",
    () => import("./Migrations/015_ProjectionTurnsSourceProposedPlan.ts"),
  ],
  [
    16,
    "CanonicalizeModelSelections",
    () => import("./Migrations/016_CanonicalizeModelSelections.ts"),
  ],
  [
    17,
    "ProjectionThreadsArchivedAt",
    () => import("./Migrations/017_ProjectionThreadsArchivedAt.ts"),
  ],
  [
    18,
    "ProjectionThreadsArchivedAtIndex",
    () => import("./Migrations/018_ProjectionThreadsArchivedAtIndex.ts"),
  ],
  [
    19,
    "ProjectionSnapshotLookupIndexes",
    () => import("./Migrations/019_ProjectionSnapshotLookupIndexes.ts"),
  ],
  [20, "AuthAccessManagement", () => import("./Migrations/020_AuthAccessManagement.ts")],
  [21, "AuthSessionClientMetadata", () => import("./Migrations/021_AuthSessionClientMetadata.ts")],
  [
    22,
    "AuthSessionLastConnectedAt",
    () => import("./Migrations/022_AuthSessionLastConnectedAt.ts"),
  ],
  [
    23,
    "ProjectionThreadShellSummary",
    () => import("./Migrations/023_ProjectionThreadShellSummary.ts"),
  ],
  [
    24,
    "BackfillProjectionThreadShellSummary",
    () => import("./Migrations/024_BackfillProjectionThreadShellSummary.ts"),
  ],
  [
    25,
    "CleanupInvalidProjectionPendingApprovals",
    () => import("./Migrations/025_CleanupInvalidProjectionPendingApprovals.ts"),
  ],
  [
    26,
    "CanonicalizeModelSelectionOptions",
    () => import("./Migrations/026_CanonicalizeModelSelectionOptions.ts"),
  ],
  [
    27,
    "ProviderSessionRuntimeInstanceId",
    () => import("./Migrations/027_ProviderSessionRuntimeInstanceId.ts"),
  ],
  [
    28,
    "ProjectionThreadSessionInstanceId",
    () => import("./Migrations/028_ProjectionThreadSessionInstanceId.ts"),
  ],
  [
    29,
    "ProjectionThreadDetailOrderingIndexes",
    () => import("./Migrations/029_ProjectionThreadDetailOrderingIndexes.ts"),
  ],
  [
    30,
    "ProjectionThreadShellArchiveIndexes",
    () => import("./Migrations/030_ProjectionThreadShellArchiveIndexes.ts"),
  ],
  [31, "AuthAuthorizationScopes", () => import("./Migrations/031_AuthAuthorizationScopes.ts")],
  [
    32,
    "AuthPairingProofKeyThumbprint",
    () => import("./Migrations/032_AuthPairingProofKeyThumbprint.ts"),
  ],
  [33, "ProjectionThreadsSettled", () => import("./Migrations/033_ProjectionThreadsSettled.ts")],
  [34, "ProjectionThreadsSnoozed", () => import("./Migrations/034_ProjectionThreadsSnoozed.ts")],
  [
    35,
    "ProjectionThreadTitleRegeneration",
    () => import("./Migrations/035_ProjectionThreadTitleRegeneration.ts"),
  ],
  [36, "ProjectionThreadsPinned", () => import("./Migrations/036_ProjectionThreadsPinned.ts")],
  [
    37,
    "ProjectionTurnsKeysetIndex",
    () => import("./Migrations/037_ProjectionTurnsKeysetIndex.ts"),
  ],
  [
    38,
    "ProjectionThreadsPinOrderKey",
    () => import("./Migrations/038_ProjectionThreadsPinOrderKey.ts"),
  ],
  [
    39,
    "ProjectionProjectsDefaultThreadEnvMode",
    () => import("./Migrations/039_ProjectionProjectsDefaultThreadEnvMode.ts"),
  ],
  [
    40,
    "ProjectionProjectFaviconPath",
    () => import("./Migrations/040_ProjectionProjectFaviconPath.ts"),
  ],
  [
    41,
    "AuthSessionClientConnection",
    () => import("./Migrations/041_AuthSessionClientConnection.ts"),
  ],
  [
    42,
    "ProjectionThreadLinkedPullRequest",
    () => import("./Migrations/042_ProjectionThreadLinkedPullRequest.ts"),
  ],
  [
    43,
    "ProjectionThreadsUnsettledAt",
    () => import("./Migrations/043_ProjectionThreadsUnsettledAt.ts"),
  ],
  [
    44,
    "ClearAutomaticProjectModelDefaults",
    () => import("./Migrations/044_ClearAutomaticProjectModelDefaults.ts"),
  ],
  [
    45,
    "ProjectionProjectsAutoPull",
    () => import("./Migrations/045_ProjectionProjectsAutoPull.ts"),
  ],
  [
    46,
    "RepairAutomaticSettlementTimestamps",
    () => import("./Migrations/046_RepairAutomaticSettlementTimestamps.ts"),
  ],
  [47, "ProjectionProjectIcon", () => import("./Migrations/047_ProjectionProjectIcon.ts")],
  [
    48,
    "ProjectionThreadBranchPullRequest",
    () => import("./Migrations/048_ProjectionThreadBranchPullRequest.ts"),
  ],
  [
    49,
    "ProjectionThreadsActiveOrderKey",
    () => import("./Migrations/049_ProjectionThreadsActiveOrderKey.ts"),
  ],
  [
    50,
    "ProjectionThreadPullRequests",
    () => import("./Migrations/050_ProjectionThreadPullRequests.ts"),
  ],
  [
    51,
    "ProjectionThreadMessageContext",
    () => import("./Migrations/051_ProjectionThreadMessageContext.ts"),
  ],
  [
    52,
    "ProjectionThreadTitleState",
    () => import("./Migrations/052_ProjectionThreadTitleState.ts"),
  ],
  [53, "PullRequestFilesViewed", () => import("./Migrations/053_PullRequestFilesViewed.ts")],
  [
    54,
    "ProjectionThreadsAutoSettleDisabledAt",
    () => import("./Migrations/054_ProjectionThreadsAutoSettleDisabledAt.ts"),
  ],
  [55, "OrchestrationV2", () => import("./Migrations/055_OrchestrationV2.ts")],
  [
    56,
    "RemoveRedundantProjectionIndexes",
    () => import("./Migrations/056_RemoveRedundantProjectionIndexes.ts"),
  ],
  [57, "ScheduledTaskWebhooks", () => import("./Migrations/057_ScheduledTaskWebhooks.ts")],
  [58, "WebhookRelayDeliveries", () => import("./Migrations/058_WebhookRelayDeliveries.ts")],
  [59, "McpAppModelContext", () => import("./Migrations/059_McpAppModelContext.ts")],
  [
    60,
    "ThreadSnapshotWindowIndexes",
    () => import("./Migrations/060_ThreadSnapshotWindowIndexes.ts"),
  ],
  [61, "PullRequestReviewGuides", () => import("./Migrations/061_PullRequestReviewGuides.ts")],
  [62, "ThreadFailureLookupIndex", () => import("./Migrations/062_ThreadFailureLookupIndex.ts")],
  [63, "DropUnusedV1Projections", () => import("./Migrations/063_DropUnusedV1Projections.ts")],
  [
    64,
    "CanonicalizeThreadPullRequestLinks",
    () => import("./Migrations/064_CanonicalizeThreadPullRequestLinks.ts"),
  ],
  [65, "CodexUsageNativeTurnIndex", () => import("./Migrations/065_CodexUsageNativeTurnIndex.ts")],
  [
    66,
    "RepairClientSettlementTimestamps",
    () => import("./Migrations/066_RepairClientSettlementTimestamps.ts"),
  ],
  [67, "WebhookDedupe", () => import("./Migrations/067_WebhookDedupe.ts")],
  [68, "ShellStopRequestIndex", () => import("./Migrations/068_ShellStopRequestIndex.ts")],
  [69, "ThreadMessageSearch", () => import("./Migrations/069_ThreadMessageSearch.ts")],
  [70, "PeerLinks", () => import("./Migrations/070_PeerLinks.ts")],
  [71, "PeerLinkFence", () => import("./Migrations/071_PeerLinkFence.ts")],
  [72, "WaitingLinkRequestIndex", () => import("./Migrations/072_WaitingLinkRequestIndex.ts")],
  [73, "ActiveTurnItemIndexes", () => import("./Migrations/073_ActiveTurnItemIndexes.ts")],
  [
    74,
    "ExcludeAttachmentPlaceholdersFromSearch",
    () => import("./Migrations/074_ExcludeAttachmentPlaceholdersFromSearch.ts"),
  ],
  [75, "SubagentDeliveryState", () => import("./Migrations/075_SubagentDeliveryState.ts")],
  [
    76,
    "ProjectionProjectsPinArchive",
    () => import("./Migrations/076_ProjectionProjectsPinArchive.ts"),
  ],
  [
    77,
    "RepairBooleanSettledOverride",
    () => import("./Migrations/077_RepairBooleanSettledOverride.ts"),
  ],
  [
    78,
    "DropOrchestrationEventCorrelationIndex",
    () => import("./Migrations/078_DropOrchestrationEventCorrelationIndex.ts"),
  ],
  [79, "DelegatedRecoveryIndexes", () => import("./Migrations/079_DelegatedRecoveryIndexes.ts")],
  [80, "ScheduledTaskThreadMode", () => import("./Migrations/080_ScheduledTaskThreadMode.ts")],
  [
    81,
    "ProjectionMessageSearchText",
    () => import("./Migrations/081_ProjectionMessageSearchText.ts"),
  ],
  [82, "TurnItemConversationIndex", () => import("./Migrations/082_TurnItemConversationIndex.ts")],
  [83, "CommandReadIndexes", () => import("./Migrations/083_CommandReadIndexes.ts")],
  [84, "LastExecutedRunIndex", () => import("./Migrations/084_LastExecutedRunIndex.ts")],
  [85, "TurnItemCounts", () => import("./Migrations/085_TurnItemCounts.ts")],
  [86, "QueuedTurnInputIndex", () => import("./Migrations/086_QueuedTurnInputIndex.ts")],
  [
    87,
    "ProjectionProjectsCustomTitle",
    () => import("./Migrations/087_ProjectionProjectsCustomTitle.ts"),
  ],
  [88, "TurnItemTypeStatusIndex", () => import("./Migrations/088_TurnItemTypeStatusIndex.ts")],
  [89, "ShellThreadReadIndexes", () => import("./Migrations/089_ShellThreadReadIndexes.ts")],
  [90, "AuthConnectDevices", () => import("./Migrations/090_AuthConnectDevices.ts")],
  [91, "AuthConnectDeniedRequests", () => import("./Migrations/091_AuthConnectDeniedRequests.ts")],
  [
    92,
    "QueuedTurnInputIndexJsonValid",
    () => import("./Migrations/092_QueuedTurnInputIndexJsonValid.ts"),
  ],
  [93, "ProviderTurnAttemptIndex", () => import("./Migrations/093_ProviderTurnAttemptIndex.ts")],
  [
    94,
    "TurnItemMessageOrdinalIndex",
    () => import("./Migrations/094_TurnItemMessageOrdinalIndex.ts"),
  ],
  [95, "TurnItemInlineWorkOutput", () => import("./Migrations/095_TurnItemInlineWorkOutput.ts")],
  [
    96,
    "RepairStaleTitleRegeneration",
    () => import("./Migrations/096_RepairStaleTitleRegeneration.ts"),
  ],
  [97, "IssueTrackerBindings", () => import("./Migrations/097_IssueTrackerBindings.ts")],
  [98, "ActiveShellIndexIndexes", () => import("./Migrations/098_ActiveShellIndexIndexes.ts")],
  [99, "BackgroundRecoveryIndexes", () => import("./Migrations/099_BackgroundRecoveryIndexes.ts")],
  [100, "TurnStartReadIndexes", () => import("./Migrations/100_TurnStartReadIndexes.ts")],
  [101, "DelegatedTaskReadIndexes", () => import("./Migrations/101_DelegatedTaskReadIndexes.ts")],
  [102, "ThreadItemCounts", () => import("./Migrations/102_ThreadItemCounts.ts")],
  [
    103,
    "IssueTrackerAdditionalScopes",
    () => import("./Migrations/103_IssueTrackerAdditionalScopes.ts"),
  ],
  [
    104,
    "ProjectionProjectsTrackedFolders",
    () => import("./Migrations/104_ProjectionProjectsTrackedFolders.ts"),
  ],
  [105, "TaskFolders", () => import("./Migrations/105_TaskFolders.ts")],
  [106, "WorktreePathKeyIndex", () => import("./Migrations/106_WorktreePathKeyIndex.ts")],
  [107, "DeferredSlashCommandIndex", () => import("./Migrations/107_DeferredSlashCommandIndex.ts")],
  [108, "AgentFeedback", () => import("./Migrations/108_AgentFeedback.ts")],
  [109, "IssueTrackerAccounts", () => import("./Migrations/109_IssueTrackerAccounts.ts")],
  [110, "Workflows", () => import("./Migrations/110_Workflows.ts")],
  [111, "SupersededRunAttemptIndex", () => import("./Migrations/111_SupersededRunAttemptIndex.ts")],
  [112, "LayoutCommandApprovals", () => import("./Migrations/112_LayoutCommandApprovals.ts")],
  [113, "WorkflowSkippedRuns", () => import("./Migrations/113_WorkflowSkippedRuns.ts")],
  [114, "WorkflowRunIndexes", () => import("./Migrations/114_WorkflowRunIndexes.ts")],
  [115, "WorkflowRunTags", () => import("./Migrations/115_WorkflowRunTags.ts")],
  [116, "ForkHistoryMembership", () => import("./Migrations/116_ForkHistoryMembership.ts")],
  [117, "WorkflowMailSender", () => import("./Migrations/117_WorkflowMailSender.ts")],
  [118, "WorkflowPools", () => import("./Migrations/118_WorkflowPools.ts")],
  [119, "IssueAutomation", () => import("./Migrations/119_IssueAutomation.ts")],
  [120, "PrReviewWorkstation", () => import("./Migrations/120_PrReviewWorkstation.ts")],
  [121, "IssueAutomationFeishu", () => import("./Migrations/121_IssueAutomationFeishu.ts")],
  [122, "IssueAutomationRunLinks", () => import("./Migrations/122_IssueAutomationRunLinks.ts")],
  [123, "IssueAutomationRepair", () => import("./Migrations/123_IssueAutomationRepair.ts")],
  [124, "IssueAutomationMcp", () => import("./Migrations/124_IssueAutomationMcp.ts")],
  [125, "WorkflowRunSubject", () => import("./Migrations/125_WorkflowRunSubject.ts")],
  [
    126,
    "PeerLinkReachabilityErrors",
    () => import("./Migrations/126_PeerLinkReachabilityErrors.ts"),
  ],
  [127, "AgentFeedbackErrorCode", () => import("./Migrations/127_AgentFeedbackErrorCode.ts")],
  [128, "WorkflowOpenedRunReceipts", () => import("./Migrations/128_WorkflowOpenedRunReceipts.ts")],
  [129, "WorkflowRunTagIndex", () => import("./Migrations/129_WorkflowRunTagIndex.ts")],
  [130, "PullRequestThreadIndex", () => import("./Migrations/130_PullRequestThreadIndex.ts")],
  [
    131,
    "WorkflowRunReferenceLookup",
    () => import("./Migrations/131_WorkflowRunReferenceLookup.ts"),
  ],
  [
    132,
    "ScheduledTaskPendingOutcome",
    () => import("./Migrations/132_ScheduledTaskPendingOutcome.ts"),
  ],
  [
    133,
    "IssueAutomationWorkspaceSync",
    () => import("./Migrations/133_IssueAutomationWorkspaceSync.ts"),
  ],
  [
    134,
    "IssueAutomationThreadTitles",
    () => import("./Migrations/134_IssueAutomationThreadTitles.ts"),
  ],
  [135, "IssueAutomationOutcomes", () => import("./Migrations/135_IssueAutomationOutcomes.ts")],
  [136, "IssueAutomationExecution", () => import("./Migrations/136_IssueAutomationExecution.ts")],
  [
    137,
    "IssueAutomationInstanceBinding",
    () => import("./Migrations/137_IssueAutomationInstanceBinding.ts"),
  ],
  [
    138,
    "IssueAutomationFinalReports",
    () => import("./Migrations/138_IssueAutomationFinalReports.ts"),
  ],
  [139, "IssueAutomationHistory", () => import("./Migrations/139_IssueAutomationHistory.ts")],
  [
    140,
    "IssueAutomationReportOwnership",
    () => import("./Migrations/140_IssueAutomationReportOwnership.ts"),
  ],
  [
    141,
    "IssueAutomationVerifiedHistory",
    () => import("./Migrations/141_IssueAutomationVerifiedHistory.ts"),
  ],
  [
    142,
    "IssueAutomationTerminalReports",
    () => import("./Migrations/142_IssueAutomationTerminalReports.ts"),
  ],
  [
    143,
    "IssueAutomationBoundReports",
    () => import("./Migrations/143_IssueAutomationBoundReports.ts"),
  ],
  [144, "ScheduledRunPromptIndex", () => import("./Migrations/144_ScheduledRunPromptIndex.ts")],
  [
    145,
    "RunRestartContinuationIndex",
    () => import("./Migrations/145_RunRestartContinuationIndex.ts"),
  ],
  [146, "PendingSettleScripts", () => import("./Migrations/146_PendingSettleScripts.ts")],
  [147, "CleanMessageSearchIndex", () => import("./Migrations/147_CleanMessageSearchIndex.ts")],
  [148, "WorkflowRunResultPreviews", () => import("./Migrations/148_WorkflowRunResultPreviews.ts")],
  [
    149,
    "DropCommandReceiptSequenceIndex",
    () => import("./Migrations/149_DropCommandReceiptSequenceIndex.ts"),
  ],
  [
    150,
    "StripStoredToolOutputImageBytes",
    () => import("./Migrations/150_StripStoredToolOutputImageBytes.ts"),
  ],
  [
    151,
    "RefreshLinkLabelSearchText",
    () => import("./Migrations/151_RefreshLinkLabelSearchText.ts"),
  ],
  [152, "ScheduledTaskGateScript", () => import("./Migrations/152_ScheduledTaskGateScript.ts")],
  [
    153,
    "DropUnusedNodeAndTurnItemIndexes",
    () => import("./Migrations/153_DropUnusedNodeAndTurnItemIndexes.ts"),
  ],
  [154, "EffectClaimIndex", () => import("./Migrations/154_EffectClaimIndex.ts")],
  [
    155,
    "ActiveShellIndexDelegatedFrom",
    () => import("./Migrations/155_ActiveShellIndexDelegatedFrom.ts"),
  ],
  [
    156,
    "TurnItemFoldPlanningIndexes",
    () => import("./Migrations/156_TurnItemFoldPlanningIndexes.ts"),
  ],
  [157, "LimitRecoveryWakeIndex", () => import("./Migrations/157_LimitRecoveryWakeIndex.ts")],
  [158, "PendingHandoffIndex", () => import("./Migrations/158_PendingHandoffIndex.ts")],
  [159, "ThreadWorktreeLookupIndex", () => import("./Migrations/159_ThreadWorktreeLookupIndex.ts")],
  [160, "IssueThreadIndex", () => import("./Migrations/160_IssueThreadIndex.ts")],
  [161, "ScheduledTaskSendMode", () => import("./Migrations/161_ScheduledTaskSendMode.ts")],
  [
    162,
    "SubagentResultTransferIndex",
    () => import("./Migrations/162_SubagentResultTransferIndex.ts"),
  ],
  [163, "EffectOutboxPruneIndex", () => import("./Migrations/163_EffectOutboxPruneIndex.ts")],
  [164, "WorkflowStepThreadIndex", () => import("./Migrations/164_WorkflowStepThreadIndex.ts")],
  [165, "HomeWidgets", () => import("./Migrations/165_HomeWidgets.ts")],
  [
    166,
    "HomeWidgetInlineWorkOutput",
    () => import("./Migrations/166_HomeWidgetInlineWorkOutput.ts"),
  ],
  [167, "ActiveThreadGroupIndex", () => import("./Migrations/167_ActiveThreadGroupIndex.ts")],
  [168, "WebhookTaskDueIndex", () => import("./Migrations/168_WebhookTaskDueIndex.ts")],
  [169, "GuestShareLookupIndex", () => import("./Migrations/169_GuestShareLookupIndex.ts")],
  [170, "RunUpdatedEventIndex", () => import("./Migrations/170_RunUpdatedEventIndex.ts")],
  [
    171,
    "WorkflowRunsByWorkflowIndex",
    () => import("./Migrations/171_WorkflowRunsByWorkflowIndex.ts"),
  ],
  [172, "WorkflowExpiryIndexes", () => import("./Migrations/172_WorkflowExpiryIndexes.ts")],
  [173, "WorkflowRunningStepIndex", () => import("./Migrations/173_WorkflowRunningStepIndex.ts")],
  [174, "FreshContextRunIndex", () => import("./Migrations/174_FreshContextRunIndex.ts")],
  [
    175,
    "WorkflowRunsParentWaitIndex",
    () => import("./Migrations/175_WorkflowRunsParentWaitIndex.ts"),
  ],
  [176, "LiveRunForkIndex", () => import("./Migrations/176_LiveRunForkIndex.ts")],
  [
    177,
    "ProjectSettledThreadsIndex",
    () => import("./Migrations/177_ProjectSettledThreadsIndex.ts"),
  ],
] as const;

export const migrationManifest = migrationEntries.map(([id, name]) => [id, name] as const);

// Each of these scans or rewrites every turn item, event, or message: 156 took 38s on a 10 GB
// database while the rest took milliseconds. Startup screens warn before these, so tag new ones.
const LONG_MIGRATION_IDS: ReadonlySet<number> = new Set([
  60, 62, 64, 66, 68, 69, 72, 73, 81, 82, 85, 86, 88, 92, 94, 95, 99, 147, 150, 151, 156, 166,
]);

const makeMigrationLoader = (throughId?: number): Migrator.Loader<never> =>
  Effect.succeed(
    migrationEntries
      .filter(([id]) => throughId === undefined || id <= throughId)
      .map(([id, name, load]) => [id, name, Effect.promise(load)] as const),
  );

const FIRST_V2_MIGRATION_ID = 55;
const manifestNames = new Map<number, string>(migrationManifest);
export const BUILD_MIGRATION_HEAD = Math.max(...migrationManifest.map(([id]) => id));
type MigrationRow = { readonly id: number; readonly name: string };

// Earlier fork builds and upstream applied these migrations under different ids.
// Only exact id/name pairs can be released for replay by the idempotent fork migrations.
const legacyMigrationKeys = new Set([
  "106_IssueAutomation",
  "108_IssueAutomation",
  "111_IssueAutomation",
  "112_IssueAutomation",
  "117_IssueAutomation",
  "107_PrReviewWorkstation",
  "109_PrReviewWorkstation",
  "112_PrReviewWorkstation",
  "113_PrReviewWorkstation",
  "118_PrReviewWorkstation",
  "110_IssueAutomationFeishu",
  "111_IssueAutomationRunLinks",
  "112_IssueAutomationRepair",
  "113_IssueAutomationMcp",
  "126_IssueAutomationWorkspaceSync",
  "127_IssueAutomationThreadTitles",
  "128_IssueAutomationOutcomes",
  "119_WorkflowRunSubject",
  "120_PeerLinkReachabilityErrors",
  "121_AgentFeedbackErrorCode",
  "122_WorkflowOpenedRunReceipts",
  "123_WorkflowRunTagIndex",
  "124_PullRequestThreadIndex",
  "125_WorkflowRunReferenceLookup",
  "126_ScheduledTaskPendingOutcome",
  "127_ScheduledRunPromptIndex",
  "128_RunRestartContinuationIndex",
  "129_PendingSettleScripts",
  "130_CleanMessageSearchIndex",
  "131_WorkflowRunResultPreviews",
  "132_DropCommandReceiptSequenceIndex",
  "133_StripStoredToolOutputImageBytes",
  "134_RefreshLinkLabelSearchText",
  "135_ScheduledTaskGateScript",
  "136_DropUnusedNodeAndTurnItemIndexes",
  "137_EffectClaimIndex",
  "138_ActiveShellIndexDelegatedFrom",
  "139_TurnItemFoldPlanningIndexes",
  "140_LimitRecoveryWakeIndex",
  "141_PendingHandoffIndex",
  "142_ThreadWorktreeLookupIndex",
  "143_IssueThreadIndex",
  "144_ScheduledTaskSendMode",
  "145_SubagentResultTransferIndex",
  "146_EffectOutboxPruneIndex",
  "147_WorkflowStepThreadIndex",
  "148_HomeWidgets",
  "149_HomeWidgetInlineWorkOutput",
  "150_ActiveThreadGroupIndex",
  "151_WebhookTaskDueIndex",
  "152_GuestShareLookupIndex",
  "153_RunUpdatedEventIndex",
  "154_WorkflowRunsByWorkflowIndex",
  "155_WorkflowExpiryIndexes",
  "156_WorkflowRunningStepIndex",
  "157_FreshContextRunIndex",
  "158_WorkflowRunsParentWaitIndex",
  "159_LiveRunForkIndex",
  "160_ProjectSettledThreadsIndex",
]);
const isLegacyMigration = ({ id, name }: MigrationRow) => legacyMigrationKeys.has(`${id}_${name}`);

// A track switch is safe only when this build knows the recorded V2 history. Older
// databases can have site-local migrations before V2, so those remain warnings.
export function checkMigrationHistory(
  recorded: ReadonlyArray<MigrationRow>,
  throughId = BUILD_MIGRATION_HEAD,
) {
  const unknown = recorded.findLast(
    ({ id }) => id >= FIRST_V2_MIGRATION_ID && !manifestNames.has(id),
  );
  if (unknown) {
    return {
      reason: `This T3 Code build does not support database migration ${unknown.id}_${unknown.name}. Its latest migration is ${BUILD_MIGRATION_HEAD}. Start the build that wrote the database or update to a release that includes this migration.`,
    };
  }

  // Preview ids move before the migrator skips everything up to the highest recorded id.
  const legacy = recorded.filter(isLegacyMigration);
  const current = legacy.length ? recorded.filter((row) => !isLegacyMigration(row)) : recorded;
  const history = throughId < FIRST_V2_MIGRATION_ID ? current : reconciledV2PreviewHistory(current);
  if (history === null) {
    return {
      reason:
        "Cannot upgrade V2 preview with unexpected later migrations. Start the build that wrote this database.",
    };
  }
  const latest = history.at(-1)?.id ?? 0;
  const names = new Map(history.map(({ id, name }) => [id, name]));
  for (const [id, name] of migrationManifest) {
    if (id < FIRST_V2_MIGRATION_ID || id > latest || id > throughId) continue;
    const actual = names.get(id);
    if (actual !== name) {
      return {
        reason: `This database's migration history would skip ${id}_${name} (recorded: ${actual ?? "nothing"}). Start the build that wrote it, or report this migration history so an upgrade path can be added.`,
      };
    }
  }
  return { history, latest, preview: history !== current, legacy };
}

export const checkMigrations = Effect.fn("checkMigrations")(function* (throughId?: number) {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
  `;
  if (tables.length === 0) return { latest: 0, preview: false, legacy: [] };
  const recorded = yield* sql<MigrationRow>`
    SELECT migration_id AS id, name FROM effect_sql_migrations ORDER BY migration_id
  `;
  const result = checkMigrationHistory(recorded, throughId);
  if (result.reason !== undefined) {
    return yield* new Migrator.MigrationError({ kind: "BadState", message: result.reason });
  }
  if (result.legacy.some((row) => row.name === "AgentFeedbackErrorCode")) {
    const { hasAgentFeedbackErrorCode } = yield* Effect.promise(
      () => import("./Migrations/127_AgentFeedbackErrorCode.ts"),
    );
    if (!(yield* hasAgentFeedbackErrorCode)) {
      return yield* new Migrator.MigrationError({
        kind: "BadState",
        message:
          "Upstream migration 121_AgentFeedbackErrorCode does not match the database schema.",
      });
    }
  }
  const divergent = result.history.flatMap(({ id, name }) => {
    const expected = manifestNames.get(id);
    return expected === name ? [] : [`${id}:${name} (this build: ${expected ?? "unknown"})`];
  });
  if (divergent.length > 0) {
    yield* Effect.logWarning(
      "Database migration history diverges from this build; recorded migration ids are skipped, not reconciled by name.",
    ).pipe(Effect.annotateLogs({ divergent }));
  }
  return { latest: result.latest, preview: result.preview, legacy: result.legacy };
});

export const isDatabaseBusy = (cause: unknown) =>
  SqlError.isSqlError(cause) && cause.reason._tag === "LockTimeoutError";

// Closing a writer can checkpoint a WAL left by a crashed server, even without a single write.
export const checkDatabaseFile = Effect.fn("checkDatabaseFile")(function* (
  filename: string,
  options?: {
    readonly writerWorker?: boolean;
    readonly sqliteClientLayer?: typeof NodeSqliteClient.layer;
  },
) {
  const clientLayer = options?.sqliteClientLayer ?? NodeSqliteClient.layer;
  yield* checkMigrations().pipe(
    Effect.provide(
      clientLayer({
        ...(options?.writerWorker === undefined ? {} : { writerWorker: options.writerWorker }),
        filename,
        readonly: true,
      }),
    ),
  );
});

const run = Migrator.make({});

export interface RunMigrationsOptions {
  readonly toMigrationInclusive?: number | undefined;
}

export const runMigrations = Effect.fn("runMigrations")(function* ({
  toMigrationInclusive,
}: RunMigrationsOptions = {}) {
  const progress = yield* Effect.serviceOption(DatabaseMigrationProgress.DatabaseMigrationProgress);
  const {
    latest: latestRecordedId,
    preview,
    legacy,
  } = yield* checkMigrations(toMigrationInclusive);
  // The desktop waits past its readiness budget until the finished line follows this one.
  if (preview || latestRecordedId < (toMigrationInclusive ?? BUILD_MIGRATION_HEAD)) {
    yield* Effect.log(DATABASE_MIGRATIONS_STARTED_MESSAGE);
  }
  const sql = yield* SqlClient.SqlClient;
  const previewMigrations =
    legacy.length || preview
      ? yield* sql.withTransaction(
          Effect.gen(function* () {
            for (const { id, name } of legacy) {
              yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id = ${id} AND name = ${name}`;
            }
            return preview ? yield* reconcileV2PreviewMigration() : [];
          }),
        )
      : [];
  const pending = migrationEntries.filter(
    ([id]) =>
      id > latestRecordedId && (toMigrationInclusive === undefined || id <= toMigrationInclusive),
  );
  // One transaction per migration: an index build on a large database can take minutes, and a
  // restart then resumes after the last finished migration instead of rolling all of them back.
  const executedMigrations: Array<readonly [id: number, name: string]> = [...previewMigrations];
  yield* Effect.gen(function* () {
    for (const [index, [id, name]] of pending.entries()) {
      const step = {
        current: index + 1,
        total: pending.length,
        ...(LONG_MIGRATION_IDS.has(id) ? { long: true } : {}),
      };
      if (Option.isSome(progress)) {
        yield* Ref.set(progress.value.current, step);
      }
      if (latestRecordedId > 0) {
        yield* Effect.log(formatDatabaseMigrationProgress(step)).pipe(
          Effect.annotateLogs({
            migration: `${id}_${name}`,
            progress: `${index + 1} of ${pending.length}`,
          }),
        );
      }
      executedMigrations.push(...(yield* run({ loader: makeMigrationLoader(id) })));
    }
  }).pipe(
    Effect.ensuring(Option.isSome(progress) ? Ref.set(progress.value.current, null) : Effect.void),
  );
  const migrations = executedMigrations.map(([id, name]) => `${id}_${name}`);
  yield* migrations.length === 0
    ? Effect.logDebug("Database schema is current")
    : Effect.log(DATABASE_MIGRATIONS_FINISHED_MESSAGE).pipe(Effect.annotateLogs({ migrations }));

  return executedMigrations;
});
