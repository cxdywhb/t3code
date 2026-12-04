import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { runMigrations } from "../Migrations.ts";
import correctOutcomes from "./135_IssueAutomationOutcomes.ts";

const memory = NodeSqliteClient.layer({ filename: ":memory:" });
describe("Issue automation outcome migrations", () => {
  it.effect(
    "recovers primary message nodes after 137 without promoting asynchronous or delegated replies",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: 137 });
        for (const id of [
          "timed-out",
          "async",
          "corrected",
          "edited",
          "unlinked-child",
          "unlinked-main",
        ]) {
          const inferred = id === "corrected" || id === "edited";
          yield* sql`INSERT INTO issue_automation_tasks
          (task_id,connector_id,platform,scope_id,scope_name,issue_key,display_key,issue_title,issue_url,
          issue_status,trigger_kind,action_mode,stage,primary_thread_id,primary_run_id,assigned_model_label,
          diagnosis_report,last_error,steps_json,created_at,updated_at)
          VALUES(${id},'tracker','zentao','7','Seven','4','#4','Bug','https://example.test','active','manual','auto_resolve',
          ${inferred ? "needs_human" : "failed"},${id},${id},'custom',${inferred ? "question" : null},
          ${inferred ? null : "runModelTurn: 模型执行超时（超过 25 分钟）"},
          json_array(json_object('at','2026-12-02','message','历史结果校正：已恢复最终报告，请核实后续审查或写回。')),
          '2026-12-01',${id === "edited" ? "2026-12-03" : "2026-12-02"})`;
          const root = "root:" + id;
          yield* sql`INSERT INTO orchestration_v2_projection_runs
          (run_id,thread_id,ordinal,provider,status,requested_at,completed_at,payload_json)
          VALUES(${id},${id},1,'custom','completed','2026-12-01','2026-12-02',json_object('rootNodeId',${root}))`;
          for (const [ordinal, kind] of ["primary", "question", "child"].entries()) {
            if (id === "async" && kind === "primary") continue;
            const node = kind === "question" ? root : id + ":" + kind;
            const key = id + ":" + kind;
            yield* sql`INSERT INTO orchestration_v2_projection_nodes
            (node_id,thread_id,run_id,parent_node_id,root_node_id,kind,status,payload_json)
            VALUES(${node},${id},${id},${kind === "question" ? null : kind === "child" ? "delegated" : root},${root},'assistant_message','completed','{}')`;
            yield* sql`INSERT INTO orchestration_v2_projection_messages
            (message_id,thread_id,run_id,node_id,role,streaming,created_at,updated_at,payload_json)
            VALUES(${key},${id},${id},${node},'assistant',0,'2026-12-01','2026-12-02',json_object('text',${kind}))`;
            if (
              (id === "unlinked-child" && kind === "child") ||
              (id === "unlinked-main" && kind === "question")
            )
              continue;
            yield* sql`INSERT INTO orchestration_v2_projection_turn_items
            (turn_item_id,thread_id,run_id,node_id,ordinal,type,status,updated_at,payload_json)
            VALUES(${key},${id},${id},${node},${ordinal + 1},'assistant_message','completed','2026-12-02',
            json_object('phase',${kind === "child" ? "final_answer" : null},
              'nativeItemRef',json_object('driver','codex'),'delivery',${kind === "question" ? "async" : null},'messageId',${key}))`;
          }
        }
        yield* runMigrations({ toMigrationInclusive: 138 });
        assert.deepEqual(
          yield* sql`SELECT task_id,stage,diagnosis_report FROM issue_automation_tasks ORDER BY task_id`,
          [
            { task_id: "async", stage: "failed", diagnosis_report: null },
            { task_id: "corrected", stage: "needs_human", diagnosis_report: "primary" },
            { task_id: "edited", stage: "needs_human", diagnosis_report: "question" },
            { task_id: "timed-out", stage: "needs_human", diagnosis_report: "primary" },
            { task_id: "unlinked-child", stage: "needs_human", diagnosis_report: "primary" },
            { task_id: "unlinked-main", stage: "failed", diagnosis_report: null },
          ],
        );
      }).pipe(Effect.provide(memory)),
  );
  it.effect("corrects only untouched completions previously inferred by migration 135", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 135 });
      for (const [id, updated] of [
        ["old", "2026-12-01"],
        ["later", "2026-12-02"],
      ]) {
        yield* sql`INSERT INTO issue_automation_tasks
          (task_id,connector_id,platform,scope_id,scope_name,issue_key,display_key,issue_title,issue_url,
          issue_status,trigger_kind,action_mode,stage,assigned_model_label,diagnosis_report,steps_json,created_at,updated_at)
          VALUES(${id},'tracker','zentao','7','Seven','4','#4','Bug','https://example.test','active','poll','fix_worktree_review',
          'completed','model','report',json_array(json_object('at','2026-12-01','message','历史结果校正：已从原模型轮次恢复最终报告。')),
          '2026-12-01',${updated})`;
      }
      yield* runMigrations();
      assert.deepEqual(
        yield* sql`SELECT task_id,stage,diagnosis_report FROM issue_automation_tasks ORDER BY task_id`,
        [
          { task_id: "later", stage: "completed", diagnosis_report: "report" },
          { task_id: "old", stage: "needs_human", diagnosis_report: "report" },
        ],
      );
      assert.deepEqual(yield* runMigrations(), []);
    }).pipe(Effect.provide(memory)),
  );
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
          ["terminal", null, timeout],
          ["unphased-other", null, timeout],
          ["stopped", null, "runModelTurn: 模型会话以状态 interrupted 结束"],
          ["cancelled", null, "runModelTurn: 模型会话以状态 cancelled 结束"],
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
          VALUES (${id},${id},1,${id === "unphased-other" ? "other" : "codex"},${id === "stopped" ? "interrupted" : id === "cancelled" ? "cancelled" : "completed"},'2026-12-01','2026-12-03','{}')`;
          yield* sql`INSERT INTO orchestration_v2_projection_messages
          (message_id,thread_id,run_id,role,streaming,created_at,updated_at,payload_json)
          VALUES (${id},${id},${id},'assistant',0,'2026-12-03','2026-12-03',json_object('text',${id}))`;
          yield* sql`INSERT INTO orchestration_v2_projection_turn_items
          (turn_item_id,thread_id,run_id,ordinal,type,status,updated_at,payload_json)
          VALUES (${id},${id},${id},1,'assistant_message','completed','2026-12-03',json_object('phase',${phase},'messageId',${id}))`;
        }
        yield* sql`UPDATE issue_automation_tasks SET profile_id='changed', action_mode='diagnose_only' WHERE task_id='late'`;
        yield* sql`INSERT INTO issue_automation_profiles(profile_id,connector_id,name,scope_id,scope_name,
          repositories_json,models_json,filter_json,policy_json,updated_at)
          VALUES ('changed','connector','Edited after execution','product','Product','{}','{}','{}','{"autoWriteComment":false}','2026-12-04')`;
        yield* runMigrations();
        yield* correctOutcomes;
        assert.deepEqual(
          yield* sql`
        SELECT task_id, stage, diagnosis_report, json_array_length(steps_json) AS corrections
        FROM issue_automation_tasks ORDER BY task_id
      `,
          [
            { task_id: "cancelled", stage: "cancelled", diagnosis_report: null, corrections: 1 },
            { task_id: "late", stage: "needs_human", diagnosis_report: "late", corrections: 1 },
            { task_id: "progress", stage: "failed", diagnosis_report: null, corrections: 0 },
            { task_id: "stopped", stage: "cancelled", diagnosis_report: null, corrections: 1 },
            {
              task_id: "terminal",
              stage: "needs_human",
              diagnosis_report: "terminal",
              corrections: 1,
            },
            { task_id: "unphased-other", stage: "failed", diagnosis_report: null, corrections: 0 },
            { task_id: "writeback", stage: "failed", diagnosis_report: null, corrections: 0 },
          ],
        );
      }).pipe(Effect.provide(memory)),
  );
});
