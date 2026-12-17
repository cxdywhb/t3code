import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as Ref from "effect/Ref";
import * as Logger from "effect/Logger";
import * as Console from "effect/Console";
import * as NodeUtil from "node:util";
import type { DatabaseMigrationProgress as Progress } from "@t3tools/contracts";
import {
  databaseMigrationProgress,
  DATABASE_MIGRATION_PROGRESS_MESSAGE,
} from "@t3tools/shared/databaseMigrationLog";
import * as DatabaseMigrationProgress from "./DatabaseMigrationProgress.ts";

import DropIndexes from "./Migrations/153_DropUnusedNodeAndTurnItemIndexes.ts";
import EffectClaimIndex from "./Migrations/154_EffectClaimIndex.ts";
import IssueAutomation from "./Migrations/119_IssueAutomation.ts";
import PrReviewWorkstation from "./Migrations/120_PrReviewWorkstation.ts";
import WorkflowSubject from "./Migrations/125_WorkflowRunSubject.ts";
import PeerReachability from "./Migrations/126_PeerLinkReachabilityErrors.ts";
import WorkflowOpenedRunReceipts from "./Migrations/128_WorkflowOpenedRunReceipts.ts";
import WorkflowRunTagIndex from "./Migrations/129_WorkflowRunTagIndex.ts";
import PullRequestThreadIndex from "./Migrations/130_PullRequestThreadIndex.ts";
import ScheduledTaskPendingOutcome from "./Migrations/132_ScheduledTaskPendingOutcome.ts";
import WorkflowRunReferenceLookup from "./Migrations/131_WorkflowRunReferenceLookup.ts";
import ScheduledRunPromptIndex from "./Migrations/144_ScheduledRunPromptIndex.ts";
import RunRestartContinuationIndex from "./Migrations/145_RunRestartContinuationIndex.ts";
import PendingSettleScripts from "./Migrations/146_PendingSettleScripts.ts";
import CleanMessageSearchIndex from "./Migrations/147_CleanMessageSearchIndex.ts";
import DropCommandReceiptSequenceIndex from "./Migrations/149_DropCommandReceiptSequenceIndex.ts";
import StripStoredToolOutputImageBytes from "./Migrations/150_StripStoredToolOutputImageBytes.ts";
import WorkflowRunResultPreviews from "./Migrations/148_WorkflowRunResultPreviews.ts";
import { BUILD_MIGRATION_HEAD, migrationManifest, runMigrations } from "./Migrations.ts";

const v2Migrations = migrationManifest.filter(([id]) => id >= 55);
const newerMigrationId = BUILD_MIGRATION_HEAD + 1;

const history = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
    SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
  `;
  return rows.map((row) => [row.migration_id, row.name] as const);
});

const v2TableCount = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'orchestration_v2_%'
  `;
  return rows.length;
});

describe("runMigrations", () => {
  it.effect.each(["valid", "upstream-126", "upstream-137", "wrong-index", "unknown-id"] as const)(
    "reconciles upstream 121 atomically (%s)",
    (scenario) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: 118 });
        yield* WorkflowSubject;
        yield* PeerReachability;
        yield* sql`ALTER TABLE agent_feedback ADD COLUMN error_code TEXT`;
        if (scenario === "wrong-index") {
          yield* sql`CREATE INDEX agent_feedback_problem_idx ON agent_feedback(created_at, subject)`;
        } else {
          yield* sql`CREATE INDEX agent_feedback_problem_idx ON agent_feedback(subject, created_at)`;
        }
        yield* sql`INSERT INTO agent_feedback (id, created_at, kind, subject, expected, actual,
        workaround, source, error_code) VALUES ('sample', 'now', 'tool', 'subject', '', '', '', 'test', 'E1')`;
        yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES
        (119, 'WorkflowRunSubject'), (120, 'PeerLinkReachabilityErrors'), (121, 'AgentFeedbackErrorCode')`;
        if (scenario === "unknown-id")
          yield* sql`INSERT INTO effect_sql_migrations (migration_id,name) VALUES (122,'UnknownMigration')`;
        if (scenario === "upstream-126" || scenario === "upstream-137") {
          yield* WorkflowOpenedRunReceipts;
          yield* WorkflowRunTagIndex;
          yield* PullRequestThreadIndex;
          yield* WorkflowRunReferenceLookup;
          yield* ScheduledTaskPendingOutcome;
          yield* sql`INSERT INTO workflow_opened_run_receipts VALUES ('demo', 'original')`;
          yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES
            (122,'WorkflowOpenedRunReceipts'), (123,'WorkflowRunTagIndex'),
            (124,'PullRequestThreadIndex'), (125,'WorkflowRunReferenceLookup'), (126,'ScheduledTaskPendingOutcome')`;
        }
        if (scenario === "upstream-137") {
          yield* ScheduledRunPromptIndex;
          yield* RunRestartContinuationIndex;
          yield* PendingSettleScripts;
          yield* CleanMessageSearchIndex;
          yield* WorkflowRunResultPreviews;
          yield* DropCommandReceiptSequenceIndex;
          yield* StripStoredToolOutputImageBytes;
          yield* sql`INSERT INTO workflow_runs
            (run_id, workflow, version, engine_tag, idempotency_key, title, status, started_at, updated_at)
            VALUES ('original', 'demo', 1, 'demo', 'original', 'demo', 'completed', 'now', 'now')`;
          yield* sql`INSERT INTO workflow_run_result_previews VALUES ('original','{"ok":true}')`;
          yield* sql`INSERT INTO pending_settle_scripts VALUES ('queued','yesterday')`;
          yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES
            (127,'ScheduledRunPromptIndex'), (128,'RunRestartContinuationIndex'),
            (129,'PendingSettleScripts'), (130,'CleanMessageSearchIndex'), (131,'WorkflowRunResultPreviews'),
            (132,'DropCommandReceiptSequenceIndex'), (133,'StripStoredToolOutputImageBytes'),
            (134,'RefreshLinkLabelSearchText'), (135,'ScheduledTaskGateScript'),
            (136,'DropUnusedNodeAndTurnItemIndexes'), (137,'EffectClaimIndex')`;
          yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN gate_script TEXT`;
          yield* DropIndexes;
          yield* EffectClaimIndex;
        }
        const before = yield* history;
        if (scenario === "valid" || scenario === "upstream-126" || scenario === "upstream-137") {
          yield* runMigrations();
          assert.deepStrictEqual(yield* history, migrationManifest);
          if (scenario === "upstream-126" || scenario === "upstream-137") {
            assert.deepStrictEqual(yield* sql`SELECT * FROM workflow_opened_run_receipts`, [
              { workflow: "demo", idempotency_key: "original" },
            ]);
          }
          assert.lengthOf(
            yield* sql`SELECT name FROM sqlite_master WHERE type='table' AND
          name IN ('issue_automation_tasks','pr_review_presets')`,
            2,
          );
          if (scenario === "upstream-137") {
            assert.deepStrictEqual(
              yield* sql`SELECT run_id, preview_json FROM workflow_run_result_previews`,
              [{ run_id: "original", preview_json: '{"ok":true}' }],
            );
            assert.deepStrictEqual(
              yield* sql`SELECT thread_id, settled_at FROM pending_settle_scripts`,
              [{ thread_id: "queued", settled_at: "yesterday" }],
            );
          }
          assert.deepStrictEqual(yield* runMigrations(), []);
        } else {
          assert.isTrue(Exit.isFailure(yield* Effect.exit(runMigrations())));
          assert.deepStrictEqual(yield* history, before);
        }
        assert.deepStrictEqual(yield* sql`SELECT id,error_code FROM agent_feedback`, [
          { id: "sample", error_code: "E1" },
        ]);
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect.each([150, 152, 166])("upgrades fork %i exactly once", (fromId) =>
    Effect.gen(function* () {
      yield* runMigrations({ toMigrationInclusive: fromId });
      assert.deepStrictEqual(
        yield* runMigrations(),
        migrationManifest.filter(([id]) => id > fromId),
      );
      assert.deepStrictEqual(yield* runMigrations(), []);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect.each([106, 108, 111, 112, 117])(
    "upgrades fork tables originally registered at %i",
    (firstId) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: firstId - 1 });
        yield* IssueAutomation;
        yield* PrReviewWorkstation;
        yield* sql`INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (${firstId}, 'IssueAutomation'), (${firstId + 1}, 'PrReviewWorkstation')`;
        yield* sql`INSERT INTO issue_automation_connectors
        (connector_id, platform, name, base_url, account, status, updated_at)
        VALUES ('existing', 'zentao', 'team', 'https://example.test/team', 'user', 'connected', '2026-01-01')`;
        yield* sql`INSERT INTO pr_review_presets (preset_id, name, reviewer_models_json, updated_at)
        VALUES ('existing', 'team review', '[]', '2026-01-01')`;

        yield* runMigrations();
        assert.deepStrictEqual(yield* history, migrationManifest);
        assert.lengthOf(
          yield* sql`
        SELECT name FROM sqlite_master
        WHERE name = 'orchestration_v2_projection_run_attempts_superseded_idx'
      `,
          1,
        );
        assert.deepStrictEqual(yield* sql`SELECT base_url FROM issue_automation_connectors`, [
          { base_url: "https://example.test/team" },
        ]);
        assert.deepStrictEqual(yield* sql`SELECT name FROM pr_review_presets`, [
          { name: "team review" },
        ]);
        assert.deepStrictEqual(yield* runMigrations(), []);
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("refuses to start when another migration took a V2 id", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 54 });
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name) VALUES (55, 'FutureMainMigration')
      `;
      const before = yield* history;

      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 54 }), []);
      const exit = yield* Effect.exit(runMigrations());

      assert.isTrue(Exit.isFailure(exit));
      assert.include(String(exit), "55_OrchestrationV2 (recorded: FutureMainMigration)");
      assert.deepStrictEqual(yield* history, before);
      assert.strictEqual(yield* v2TableCount, 0);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("upgrades a database at exactly 54, then rechecks it without a write lock", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 54 });
      const current = yield* Ref.make<Progress | null>(null);
      const steps: Array<Progress | null> = [];
      const loggedSteps: Array<Progress | null> = [];
      let output = "";
      const pretty = Logger.consolePretty({ mode: "tty", colors: false });
      const logger = Logger.make((options) => {
        pretty.log(options);
        if (String(options.message).startsWith(DATABASE_MIGRATION_PROGRESS_MESSAGE)) {
          steps.push(Ref.getUnsafe(current));
          loggedSteps.push(databaseMigrationProgress(output.slice(-4_000)));
        }
      });
      assert.deepStrictEqual(
        yield* runMigrations().pipe(
          Effect.provideService(DatabaseMigrationProgress.DatabaseMigrationProgress, { current }),
          Effect.provide(Logger.layer([logger], { mergeWithExisting: false })),
          Effect.provideService(Console.Console, {
            ...globalThis.console,
            log: (...args) => {
              output += `${NodeUtil.format(...args)}\n`;
            },
          }),
        ),
        v2Migrations,
      );
      assert.deepStrictEqual(
        steps.map((step) => step && { current: step.current, total: step.total }),
        v2Migrations.map((_, index) => ({ current: index + 1, total: v2Migrations.length })),
      );
      assert.isTrue(steps.some((step) => step?.long));
      assert.deepStrictEqual(loggedSteps, steps);
      assert.isNull(yield* Ref.get(current));
      assert.deepStrictEqual(
        yield* runMigrations().pipe(
          Effect.provideService(DatabaseMigrationProgress.DatabaseMigrationProgress, { current }),
        ),
        [],
      );
      assert.isNull(yield* Ref.get(current));
      assert.deepStrictEqual(yield* history, migrationManifest);
      assert.isAbove(yield* v2TableCount, 0);

      // query_only rejects BEGIN IMMEDIATE, which CLI startup would otherwise take on the live database.
      yield* sql`PRAGMA query_only = ON`;
      assert.deepStrictEqual(yield* runMigrations(), []);
      assert.deepStrictEqual(yield* history, migrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("keeps the migrations that finished before a later one failed", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 81 });
      yield* sql`CREATE TABLE orchestration_v2_projection_turn_item_counts (thread_id TEXT)`;

      const current = yield* Ref.make<Progress | null>(null);
      const exit = yield* Effect.exit(
        runMigrations().pipe(
          Effect.provideService(DatabaseMigrationProgress.DatabaseMigrationProgress, { current }),
        ),
      );

      assert.isTrue(Exit.isFailure(exit));
      assert.isNull(yield* Ref.get(current));
      assert.deepStrictEqual(
        yield* history,
        migrationManifest.filter(([id]) => id <= 84),
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("rejects unknown migrations but permits a lower partial target", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 55 }), []);
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (${newerMigrationId}, 'NewerV2Migration')
      `;

      const failure = yield* Effect.flip(runMigrations());
      assert.equal(failure._tag, "MigrationError");
      assert.include(failure.message, `${newerMigrationId}_NewerV2Migration`);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("seeks one webhook task's claimed deliveries in delivery order", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      const rows = yield* sql<{ readonly detail: string }>`
        EXPLAIN QUERY PLAN
        SELECT delivery_id, task_json, request_json, state FROM scheduled_task_webhook_pending
        WHERE task_id = 'task' AND state IN ('dispatching', 'running', 'completed', 'failed')
        ORDER BY due_at, rowid LIMIT 1
      `;
      const details = rows.map((row) => row.detail);
      assert.isTrue(
        details.some(
          (detail) =>
            detail.includes("idx_webhook_pending_task_due") && detail.includes("task_id=?"),
        ),
        details.join("\n"),
      );
      assert.isFalse(
        details.some((detail) => detail.includes("TEMP B-TREE")),
        details.join("\n"),
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("strips image bytes stored before #49136 from tool rows with a viewedImagePath", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 131 });
      const data = "iVBORw0KGgo".padEnd(4096, "A");
      const payload = {
        id: "item-read",
        threadId: "thread-1",
        type: "dynamic_tool",
        status: "completed",
        toolName: "Read",
        viewedImagePath: "/repo/shot.png",
        input: { file_path: "/repo/shot.png" },
        output: {
          content: [{ type: "image", source: { type: "base64", data, media_type: "image/png" } }],
          structuredContent: { type: "image", file: { type: "image/png", sizeBytes: 3072 } },
        },
      };
      yield* sql`
        INSERT INTO orchestration_v2_projection_turn_items (
          turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json
        )
        VALUES (
          'item-read', 'thread-1', 1, 'dynamic_tool', 'completed',
          '2026-12-01T00:00:00.000Z', ${JSON.stringify(payload)}
        )
      `;
      yield* sql`
        INSERT INTO orchestration_events (
          event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
          command_id, causation_event_id, correlation_id, actor_kind, payload_json, metadata_json,
          application_event_version
        )
        VALUES (
          'event-read', 'thread', 'thread-1', 0, 'turn-item.updated', '2026-12-01T00:00:00.000Z',
          NULL, NULL, NULL, 'provider', ${JSON.stringify(payload)}, '{}', 2
        )
      `;

      yield* runMigrations();

      const [row] = yield* sql<{ readonly payload_json: string }>`
        SELECT payload_json FROM orchestration_v2_projection_turn_items
        WHERE turn_item_id = 'item-read'
      `;
      const source = JSON.parse(row!.payload_json).output.content[0].source;
      assert.isUndefined(source.data);
      assert.strictEqual(source.sizeBytes, 3072);
      const [event] = yield* sql<{ readonly payload_json: string }>`
        SELECT payload_json FROM orchestration_events WHERE event_id = 'event-read'
      `;
      assert.deepStrictEqual(JSON.parse(event!.payload_json), JSON.parse(row!.payload_json));
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});

// The npm launcher reads the highest migration id from these file names.
it.effect("registers every migration file", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = path.join(import.meta.dirname, "Migrations");
    const files = (yield* fs.readDirectory(dir)).flatMap((name) => {
      const match = /^(\d+)_(\w+)\.ts$/.exec(name);
      return match ? [[Number(match[1]), match[2]] as const] : [];
    });
    assert.deepStrictEqual(
      files.toSorted(([a], [b]) => a - b),
      migrationManifest,
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);
