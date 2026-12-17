import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

import { migrationManifest, runMigrations } from "./Migrations.ts";
import PullRequestFilesViewed from "./Migrations/053_PullRequestFilesViewed.ts";
import RemoveRedundantProjectionIndexes from "./Migrations/056_RemoveRedundantProjectionIndexes.ts";
import OrchestrationV2 from "./Migrations/055_OrchestrationV2.ts";
import IssueAutomationWorkspaceSync from "./Migrations/133_IssueAutomationWorkspaceSync.ts";
import IssueAutomationThreadTitles from "./Migrations/134_IssueAutomationThreadTitles.ts";
import IssueAutomationOutcomes from "./Migrations/135_IssueAutomationOutcomes.ts";
import WorkflowRunSubject from "./Migrations/125_WorkflowRunSubject.ts";
import * as Exit from "effect/Exit";

const seedPreview = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* runMigrations({ toMigrationInclusive: 52 });
  yield* Migrator.make({})({
    loader: Migrator.fromRecord({ "53_OrchestrationV2": OrchestrationV2 }),
  });
  yield* sql`
    INSERT INTO orchestration_v2_legacy_imports
      (thread_id, source_updated_at, shell_imported_at, transcript_imported_at, imported_message_count)
    VALUES ('preview-thread', '2026-09-15', '2026-09-15', '2026-09-16', 42)
  `;
  yield* sql`
    UPDATE effect_sql_migrations SET created_at = '2026-09-15 00:00:00' WHERE migration_id = 53
  `;
});

describe("V2 preview upgrade", () => {
  it.effect.each([false, true])(
    "upgrades workflow subjects (upstream migration applied: %s)",
    (upstream) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: upstream ? 118 : 124 });
        if (upstream) {
          yield* Migrator.make({})({
            loader: Migrator.fromRecord({ "119_WorkflowRunSubject": WorkflowRunSubject }),
          });
        }
        const applied = yield* runMigrations();
        assert.deepStrictEqual(
          applied,
          migrationManifest.filter(([id]) => id > (upstream ? 118 : 124)),
        );
        const columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(workflow_runs)`;
        assert.deepStrictEqual(
          columns
            .map(({ name }) => name)
            .filter((name) => name.startsWith("subject_"))
            .sort(),
          ["subject_json", "subject_key", "subject_kind", "subject_url"],
        );
        assert.deepStrictEqual(yield* runMigrations(), []);
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect(
    "applies the missing automation column when peer links already occupy version 126",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: 126 });
        yield* runMigrations();
        assert.deepStrictEqual(
          yield* sql`SELECT name FROM pragma_table_info('issue_automation_tasks') WHERE name = 'workspace_sync_json'`,
          [{ name: "workspace_sync_json" }],
        );
        assert.deepStrictEqual(yield* runMigrations(), []);
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("upgrades the automation fork with its original migration ids", () =>
    Effect.gen(function* () {
      yield* runMigrations({ toMigrationInclusive: 125 });
      yield* Migrator.make({})({
        loader: Migrator.fromRecord({
          "126_IssueAutomationWorkspaceSync": IssueAutomationWorkspaceSync,
          "127_IssueAutomationThreadTitles": IssueAutomationThreadTitles,
          "128_IssueAutomationOutcomes": IssueAutomationOutcomes,
        }),
      });
      assert.deepStrictEqual(
        yield* runMigrations(),
        migrationManifest.filter(([id]) => id >= 126),
      );
      assert.deepStrictEqual(yield* runMigrations(), []);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("upgrades a published preview without replaying V2 or losing import progress", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedPreview;
      const imports = yield* sql`SELECT * FROM orchestration_v2_legacy_imports`;
      assert.deepStrictEqual(yield* runMigrations(), [
        [53, "PullRequestFilesViewed"],
        [54, "ProjectionThreadsAutoSettleDisabledAt"],
        [56, "RemoveRedundantProjectionIndexes"],
        [57, "ScheduledTaskWebhooks"],
        [58, "WebhookRelayDeliveries"],
        [59, "McpAppModelContext"],
        [60, "ThreadSnapshotWindowIndexes"],
        [61, "PullRequestReviewGuides"],
        [62, "ThreadFailureLookupIndex"],
        [63, "DropUnusedV1Projections"],
        [64, "CanonicalizeThreadPullRequestLinks"],
        [65, "CodexUsageNativeTurnIndex"],
        [66, "RepairClientSettlementTimestamps"],
        [67, "WebhookDedupe"],
        [68, "ShellStopRequestIndex"],
        [69, "ThreadMessageSearch"],
        [70, "PeerLinks"],
        [71, "PeerLinkFence"],
        [72, "WaitingLinkRequestIndex"],
        [73, "ActiveTurnItemIndexes"],
        [74, "ExcludeAttachmentPlaceholdersFromSearch"],
        [75, "SubagentDeliveryState"],
        [76, "ProjectionProjectsPinArchive"],
        [77, "RepairBooleanSettledOverride"],
        [78, "DropOrchestrationEventCorrelationIndex"],
        [79, "DelegatedRecoveryIndexes"],
        [80, "ScheduledTaskThreadMode"],
        [81, "ProjectionMessageSearchText"],
        [82, "TurnItemConversationIndex"],
        [83, "CommandReadIndexes"],
        [84, "LastExecutedRunIndex"],
        [85, "TurnItemCounts"],
        [86, "QueuedTurnInputIndex"],
        [87, "ProjectionProjectsCustomTitle"],
        [88, "TurnItemTypeStatusIndex"],
        [89, "ShellThreadReadIndexes"],
        [90, "AuthConnectDevices"],
        [91, "AuthConnectDeniedRequests"],
        [92, "QueuedTurnInputIndexJsonValid"],
        [93, "ProviderTurnAttemptIndex"],
        [94, "TurnItemMessageOrdinalIndex"],
        [95, "TurnItemInlineWorkOutput"],
        [96, "RepairStaleTitleRegeneration"],
        [97, "IssueTrackerBindings"],
        [98, "ActiveShellIndexIndexes"],
        [99, "BackgroundRecoveryIndexes"],
        [100, "TurnStartReadIndexes"],
        [101, "DelegatedTaskReadIndexes"],
        [102, "ThreadItemCounts"],
        [103, "IssueTrackerAdditionalScopes"],
        [104, "ProjectionProjectsTrackedFolders"],
        [105, "TaskFolders"],
        [106, "WorktreePathKeyIndex"],
        [107, "DeferredSlashCommandIndex"],
        [108, "AgentFeedback"],
        [109, "IssueTrackerAccounts"],
        [110, "Workflows"],
        [111, "SupersededRunAttemptIndex"],
        [112, "LayoutCommandApprovals"],
        [113, "WorkflowSkippedRuns"],
        [114, "WorkflowRunIndexes"],
        [115, "WorkflowRunTags"],
        [116, "ForkHistoryMembership"],
        [117, "WorkflowMailSender"],
        [118, "WorkflowPools"],
        [119, "IssueAutomation"],
        [120, "PrReviewWorkstation"],
        [121, "IssueAutomationFeishu"],
        [122, "IssueAutomationRunLinks"],
        [123, "IssueAutomationRepair"],
        [124, "IssueAutomationMcp"],
        [125, "WorkflowRunSubject"],
        [126, "PeerLinkReachabilityErrors"],
        [127, "AgentFeedbackErrorCode"],
        [128, "WorkflowOpenedRunReceipts"],
        [129, "WorkflowRunTagIndex"],
        [130, "PullRequestThreadIndex"],
        [131, "WorkflowRunReferenceLookup"],
        [132, "ScheduledTaskPendingOutcome"],
        [133, "IssueAutomationWorkspaceSync"],
        [134, "IssueAutomationThreadTitles"],
        [135, "IssueAutomationOutcomes"],
        [136, "IssueAutomationExecution"],
        [137, "IssueAutomationInstanceBinding"],
        [138, "IssueAutomationFinalReports"],
        [139, "IssueAutomationHistory"],
        [140, "IssueAutomationReportOwnership"],
        [141, "IssueAutomationVerifiedHistory"],
        [142, "IssueAutomationTerminalReports"],
        [143, "IssueAutomationBoundReports"],
        [144, "ScheduledRunPromptIndex"],
        [145, "RunRestartContinuationIndex"],
        [146, "PendingSettleScripts"],
        [147, "CleanMessageSearchIndex"],
        [148, "WorkflowRunResultPreviews"],
        [149, "DropCommandReceiptSequenceIndex"],
        [150, "StripStoredToolOutputImageBytes"],
        [151, "RefreshLinkLabelSearchText"],
        [152, "ScheduledTaskGateScript"],
        [153, "DropUnusedNodeAndTurnItemIndexes"],
        [154, "EffectClaimIndex"],
        [155, "ActiveShellIndexDelegatedFrom"],
        [156, "TurnItemFoldPlanningIndexes"],
        [157, "LimitRecoveryWakeIndex"],
        [158, "PendingHandoffIndex"],
        [159, "ThreadWorktreeLookupIndex"],
        [160, "IssueThreadIndex"],
        [161, "ScheduledTaskSendMode"],
        [162, "SubagentResultTransferIndex"],
        [163, "EffectOutboxPruneIndex"],
        [164, "WorkflowStepThreadIndex"],
        [165, "HomeWidgets"],
        [166, "HomeWidgetInlineWorkOutput"],
      ]);
      assert.deepStrictEqual(yield* runMigrations(), []);
      assert.deepStrictEqual(yield* sql`SELECT * FROM orchestration_v2_legacy_imports`, imports);
      const history = yield* sql<{ readonly migration_id: number; readonly name: string }>`
        SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
      `;
      assert.deepStrictEqual(
        history.map((row) => [row.migration_id, row.name] as const),
        migrationManifest,
      );
      assert.deepStrictEqual(
        yield* sql`SELECT created_at FROM effect_sql_migrations WHERE migration_id = 55`,
        [{ created_at: "2026-09-15 00:00:00" }],
      );
      yield* sql`
        INSERT INTO pull_request_files_viewed
          (provider, host, repository, number, viewer, path, revision, viewed_at)
        VALUES ('github', 'github.com', 'owner/repo', 1, 'viewer', 'file.ts', 'revision', '2026-09-17')
      `;
      assert.strictEqual((yield* sql`SELECT * FROM pull_request_files_viewed`).length, 1);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect.each([true])("upgrades preview migration 54 with index cleanup %s", (withIndexes) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 52 });
      yield* Migrator.make({})({
        loader: Migrator.fromRecord({
          "53_PullRequestFilesViewed": PullRequestFilesViewed,
          "54_OrchestrationV2": OrchestrationV2,
          ...(withIndexes
            ? { "55_RemoveRedundantProjectionIndexes": RemoveRedundantProjectionIndexes }
            : {}),
        }),
      });
      yield* runMigrations();
      assert.deepStrictEqual(yield* runMigrations(), []);
      const history = yield* sql<{
        readonly migration_id: number;
        readonly name: string;
      }>`SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id`;
      assert.deepStrictEqual(
        history.map((row) => [row.migration_id, row.name] as const),
        migrationManifest,
      );
      const columns = yield* sql<{
        readonly name: string;
      }>`PRAGMA table_info(projection_threads)`;
      assert.ok(columns.some((column) => column.name === "auto_settle_disabled_at"));
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("rolls back schema and ledger together on failure and can retry", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedPreview;
      yield* sql`
        CREATE TRIGGER fail_preview_upgrade BEFORE INSERT ON effect_sql_migrations
        WHEN NEW.name = 'PullRequestFilesViewed'
        BEGIN SELECT RAISE(ABORT, 'injected failure'); END
      `;
      assert.ok(Exit.isFailure(yield* Effect.exit(runMigrations())));
      assert.deepStrictEqual(
        yield* sql`SELECT migration_id, name FROM effect_sql_migrations WHERE migration_id >= 53`,
        [{ migration_id: 53, name: "OrchestrationV2" }],
      );
      assert.deepStrictEqual(
        yield* sql`SELECT name FROM sqlite_master WHERE name = 'pull_request_files_viewed'`,
        [],
      );
      assert.strictEqual((yield* sql`SELECT * FROM orchestration_v2_legacy_imports`).length, 1);
      yield* sql`DROP TRIGGER fail_preview_upgrade`;
      assert.deepStrictEqual(yield* runMigrations(), [
        [53, "PullRequestFilesViewed"],
        [54, "ProjectionThreadsAutoSettleDisabledAt"],
        [56, "RemoveRedundantProjectionIndexes"],
        [57, "ScheduledTaskWebhooks"],
        [58, "WebhookRelayDeliveries"],
        [59, "McpAppModelContext"],
        [60, "ThreadSnapshotWindowIndexes"],
        [61, "PullRequestReviewGuides"],
        [62, "ThreadFailureLookupIndex"],
        [63, "DropUnusedV1Projections"],
        [64, "CanonicalizeThreadPullRequestLinks"],
        [65, "CodexUsageNativeTurnIndex"],
        [66, "RepairClientSettlementTimestamps"],
        [67, "WebhookDedupe"],
        [68, "ShellStopRequestIndex"],
        [69, "ThreadMessageSearch"],
        [70, "PeerLinks"],
        [71, "PeerLinkFence"],
        [72, "WaitingLinkRequestIndex"],
        [73, "ActiveTurnItemIndexes"],
        [74, "ExcludeAttachmentPlaceholdersFromSearch"],
        [75, "SubagentDeliveryState"],
        [76, "ProjectionProjectsPinArchive"],
        [77, "RepairBooleanSettledOverride"],
        [78, "DropOrchestrationEventCorrelationIndex"],
        [79, "DelegatedRecoveryIndexes"],
        [80, "ScheduledTaskThreadMode"],
        [81, "ProjectionMessageSearchText"],
        [82, "TurnItemConversationIndex"],
        [83, "CommandReadIndexes"],
        [84, "LastExecutedRunIndex"],
        [85, "TurnItemCounts"],
        [86, "QueuedTurnInputIndex"],
        [87, "ProjectionProjectsCustomTitle"],
        [88, "TurnItemTypeStatusIndex"],
        [89, "ShellThreadReadIndexes"],
        [90, "AuthConnectDevices"],
        [91, "AuthConnectDeniedRequests"],
        [92, "QueuedTurnInputIndexJsonValid"],
        [93, "ProviderTurnAttemptIndex"],
        [94, "TurnItemMessageOrdinalIndex"],
        [95, "TurnItemInlineWorkOutput"],
        [96, "RepairStaleTitleRegeneration"],
        [97, "IssueTrackerBindings"],
        [98, "ActiveShellIndexIndexes"],
        [99, "BackgroundRecoveryIndexes"],
        [100, "TurnStartReadIndexes"],
        [101, "DelegatedTaskReadIndexes"],
        [102, "ThreadItemCounts"],
        [103, "IssueTrackerAdditionalScopes"],
        [104, "ProjectionProjectsTrackedFolders"],
        [105, "TaskFolders"],
        [106, "WorktreePathKeyIndex"],
        [107, "DeferredSlashCommandIndex"],
        [108, "AgentFeedback"],
        [109, "IssueTrackerAccounts"],
        [110, "Workflows"],
        [111, "SupersededRunAttemptIndex"],
        [112, "LayoutCommandApprovals"],
        [113, "WorkflowSkippedRuns"],
        [114, "WorkflowRunIndexes"],
        [115, "WorkflowRunTags"],
        [116, "ForkHistoryMembership"],
        [117, "WorkflowMailSender"],
        [118, "WorkflowPools"],
        [119, "IssueAutomation"],
        [120, "PrReviewWorkstation"],
        [121, "IssueAutomationFeishu"],
        [122, "IssueAutomationRunLinks"],
        [123, "IssueAutomationRepair"],
        [124, "IssueAutomationMcp"],
        [125, "WorkflowRunSubject"],
        [126, "PeerLinkReachabilityErrors"],
        [127, "AgentFeedbackErrorCode"],
        [128, "WorkflowOpenedRunReceipts"],
        [129, "WorkflowRunTagIndex"],
        [130, "PullRequestThreadIndex"],
        [131, "WorkflowRunReferenceLookup"],
        [132, "ScheduledTaskPendingOutcome"],
        [133, "IssueAutomationWorkspaceSync"],
        [134, "IssueAutomationThreadTitles"],
        [135, "IssueAutomationOutcomes"],
        [136, "IssueAutomationExecution"],
        [137, "IssueAutomationInstanceBinding"],
        [138, "IssueAutomationFinalReports"],
        [139, "IssueAutomationHistory"],
        [140, "IssueAutomationReportOwnership"],
        [141, "IssueAutomationVerifiedHistory"],
        [142, "IssueAutomationTerminalReports"],
        [143, "IssueAutomationBoundReports"],
        [144, "ScheduledRunPromptIndex"],
        [145, "RunRestartContinuationIndex"],
        [146, "PendingSettleScripts"],
        [147, "CleanMessageSearchIndex"],
        [148, "WorkflowRunResultPreviews"],
        [149, "DropCommandReceiptSequenceIndex"],
        [150, "StripStoredToolOutputImageBytes"],
        [151, "RefreshLinkLabelSearchText"],
        [152, "ScheduledTaskGateScript"],
        [153, "DropUnusedNodeAndTurnItemIndexes"],
        [154, "EffectClaimIndex"],
        [155, "ActiveShellIndexDelegatedFrom"],
        [156, "TurnItemFoldPlanningIndexes"],
        [157, "LimitRecoveryWakeIndex"],
        [158, "PendingHandoffIndex"],
        [159, "ThreadWorktreeLookupIndex"],
        [160, "IssueThreadIndex"],
        [161, "ScheduledTaskSendMode"],
        [162, "SubagentResultTransferIndex"],
        [163, "EffectOutboxPruneIndex"],
        [164, "WorkflowStepThreadIndex"],
        [165, "HomeWidgets"],
        [166, "HomeWidgetInlineWorkOutput"],
      ]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});
