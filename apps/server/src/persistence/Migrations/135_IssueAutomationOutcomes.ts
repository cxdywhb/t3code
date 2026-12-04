import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export interface ReportRun {
  run_id: string;
  provider: string;
  status: "completed" | "interrupted" | "cancelled" | "failed";
  root_node: string | null;
}

export const hasVerifiedReportEvidence = (sql: SqlClient.SqlClient) =>
  sql`NOT EXISTS (
      SELECT 1 FROM json_each((
        SELECT json_extract(step.value,'$.evidenceSources') FROM json_each(a.steps_json) step
        WHERE json_type(step.value,'$.evidenceSources') = 'array' ORDER BY step.key DESC LIMIT 1
      )) source WHERE json_extract(source.value,'$.id') GLOB 'feedback-*'
        AND json_extract(source.value,'$.feedbackVerified') IS NOT 1
    )`;

export const finalReportForRun = (sql: SqlClient.SqlClient, row: ReportRun) =>
  sql<{ text: string }>`
    WITH main_items AS (
      SELECT i.* FROM orchestration_v2_projection_turn_items i
      WHERE i.run_id = ${row.run_id} AND i.type = 'assistant_message'
      AND json_extract(i.payload_json, '$.delivery') IS NOT 'async'
      AND (i.node_id IS ${row.root_node} OR EXISTS (
        SELECT 1 FROM orchestration_v2_projection_nodes n WHERE n.node_id = i.node_id
        AND n.run_id = i.run_id AND n.kind = 'assistant_message'
        AND n.parent_node_id = ${row.root_node} AND n.root_node_id = ${row.root_node}
      ))
    )
    SELECT json_extract(m.payload_json, '$.text') AS text
    FROM main_items i JOIN orchestration_v2_projection_messages m
      ON m.message_id = json_extract(i.payload_json, '$.messageId') AND m.run_id = i.run_id
    WHERE i.status = 'completed' AND json_extract(i.payload_json, '$.streaming') IS NOT 1
      AND (json_extract(i.payload_json, '$.phase') = 'final_answer' OR (
        coalesce(json_extract(i.payload_json, '$.nativeItemRef.driver'), ${row.provider}) IN ('codex','cursor','pi','muse','opencode')
        AND ${row.status} = 'completed'
        AND json_extract(i.payload_json, '$.phase') IS NULL
        AND NOT EXISTS (SELECT 1 FROM main_items later WHERE later.ordinal > i.ordinal)
        AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_messages newer
          WHERE newer.run_id = m.run_id AND newer.role = 'assistant' AND newer.message_id <> m.message_id
            AND newer.created_at >= m.created_at AND NOT EXISTS (
              SELECT 1 FROM orchestration_v2_projection_turn_items linked WHERE linked.run_id = i.run_id
                AND linked.type = 'assistant_message' AND json_extract(linked.payload_json,'$.messageId') = newer.message_id
            ) AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_nodes child
              WHERE child.run_id = i.run_id AND child.node_id = newer.node_id AND child.root_node_id = ${row.root_node}
                AND (child.kind = 'subagent' OR (child.kind = 'assistant_message' AND child.parent_node_id IS NOT NULL
                  AND child.parent_node_id <> ${row.root_node}))))
      )) AND m.role = 'assistant'
      AND m.streaming = 0 AND trim(json_extract(m.payload_json, '$.text')) <> ''
    ORDER BY i.ordinal DESC LIMIT 1
  `;

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const candidates = yield* sql<
    ReportRun & { task_id: string; completed_at: string; local_report_only: number }
  >`
    SELECT a.task_id, r.run_id, r.status, r.provider, r.completed_at,
      json_extract(r.payload_json, '$.rootNodeId') AS root_node,
      (a.action_mode = 'diagnose_only' AND EXISTS (
        SELECT 1 FROM json_each(a.steps_json) step
        WHERE json_extract(step.value, '$.message') = '已在原会话完成诊断'
      )) AS local_report_only
    FROM issue_automation_tasks a
    JOIN orchestration_v2_projection_runs r
      ON r.run_id = a.primary_run_id AND r.thread_id = a.primary_thread_id
    WHERE r.completed_at IS NOT NULL AND r.status IN ('completed','failed','interrupted','cancelled')
      AND a.review_run_id IS NULL AND a.review_thread_id IS NULL AND a.repair_of_task_id IS NULL
      AND a.comment_synced_at IS NULL AND a.state_synced_at IS NULL
      AND a.repair_confirmed_at IS NULL AND a.workspace_sync_json IS NULL
      AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_runs other
        WHERE other.thread_id = r.thread_id AND other.run_id <> r.run_id)
      AND ${hasVerifiedReportEvidence(sql)}
      AND ((a.stage = 'failed' AND a.diagnosis_report IS NULL AND a.last_error IN (
          'runModelTurn: 模型执行超时（超过 25 分钟）', 'runModelTurn: 模型会话以状态 failed 结束',
          'runModelTurn: 模型会话以状态 interrupted 结束', 'runModelTurn: 模型会话以状态 cancelled 结束'))
        OR (a.stage = 'needs_human' AND a.diagnosis_report IS NULL AND r.status = 'completed'
          AND json_extract(a.steps_json, '$[#-1].message') = '模型轮次已结束，但没有可核实的最终报告，请检查关联会话。')
        OR (a.stage = 'completed' AND r.status IN ('failed','cancelled','interrupted')
          AND json_extract(a.steps_json, '$[#-1].message') = '本地自动诊断与修复已完成，可在工作台预览并一键同步至平台'))
  `;
  for (const row of candidates) {
    const [final] = yield* finalReportForRun(sql, row);
    if (row.status === "completed" && !final) continue;
    const stage =
      row.status === "completed"
        ? row.local_report_only
          ? "completed"
          : "needs_human"
        : row.status === "failed"
          ? "failed"
          : "cancelled";
    let error: string | null = null;
    if (stage === "failed") {
      const [failure] = yield* sql<{ message: string }>`
        SELECT json_extract(payload_json, '$.failure.message') AS message
        FROM orchestration_v2_projection_turn_items
        WHERE run_id = ${row.run_id} AND node_id = ${row.root_node} AND type = 'error' AND status = 'failed'
        ORDER BY updated_at DESC, ordinal DESC LIMIT 1
      `;
      error = failure?.message ?? "模型执行失败";
    }
    const message =
      stage === "completed"
        ? "已从原模型轮次恢复最终报告。"
        : stage === "needs_human"
          ? "已恢复最终报告，请核实后续审查或写回。"
          : stage === "cancelled"
            ? "原模型轮次已中止。"
            : error;
    yield* sql`
      UPDATE issue_automation_tasks SET stage = ${stage}, diagnosis_report = ${final?.text ?? null},
        last_error = ${error}, completed_at = ${row.completed_at}, updated_at = max(updated_at, ${row.completed_at}),
        steps_json = json_insert(steps_json, '$[#]', json_object('stage', ${stage}, 'at',
          max(updated_at, ${row.completed_at}), 'message', ${"历史结果校正：" + message}))
      WHERE task_id = ${row.task_id}
    `;
  }
});
