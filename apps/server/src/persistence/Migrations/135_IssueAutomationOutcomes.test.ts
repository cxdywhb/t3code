import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "../Migrations.ts";
import correctOutcomes from "./135_IssueAutomationOutcomes.ts";

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))("135_IssueAutomationOutcomes", (it) => {
  it.effect(
    "requires a final answer from the original run and preserves independent pipeline errors",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: 134 });
        const timeout = "runModelTurn: 模型执行超时（超过 25 分钟）";
        for (const [id, phase, error] of [
          ["late", "final_answer", timeout],
          ["progress", "commentary", timeout],
          ["writeback", "final_answer", "写回失败"],
        ] as const) {
          yield* sql`INSERT INTO issue_automation_tasks
          (task_id, connector_id, platform, scope_id, scope_name, issue_key, display_key, issue_title,
           issue_url, issue_status, trigger_kind, action_mode, stage, primary_thread_id, primary_run_id,
           assigned_model_label, last_error, created_at, updated_at)
          VALUES (${id}, 'connector', 'zentao', 'product', 'Product', ${id}, ${id}, 'Bug',
           'https://example.test', 'active', 'manual', 'auto_resolve', 'failed', ${id}, ${id},
           'model', ${error}, '2026-12-01', '2026-12-02')`;
          yield* sql`INSERT INTO orchestration_v2_projection_runs
          (run_id,thread_id,ordinal,provider,status,requested_at,completed_at,payload_json)
          VALUES (${id},${id},1,'codex','completed','2026-12-01','2026-12-03','{}')`;
          yield* sql`INSERT INTO orchestration_v2_projection_messages
          (message_id,thread_id,run_id,role,streaming,created_at,updated_at,payload_json)
          VALUES (${id},${id},${id},'assistant',0,'2026-12-03','2026-12-03',json_object('text',${id}))`;
          yield* sql`INSERT INTO orchestration_v2_projection_turn_items
          (turn_item_id,thread_id,run_id,ordinal,type,status,updated_at,payload_json)
          VALUES (${id},${id},${id},1,'assistant_message','completed','2026-12-03',json_object('phase',${phase},'messageId',${id}))`;
        }
        yield* runMigrations();
        yield* correctOutcomes;
        assert.deepEqual(
          yield* sql`
        SELECT task_id, stage, diagnosis_report, json_array_length(steps_json) AS corrections
        FROM issue_automation_tasks ORDER BY task_id
      `,
          [
            { task_id: "late", stage: "needs_human", diagnosis_report: "late", corrections: 1 },
            { task_id: "progress", stage: "failed", diagnosis_report: null, corrections: 0 },
            { task_id: "writeback", stage: "failed", diagnosis_report: null, corrections: 0 },
          ],
        );
      }),
  );
});
