// Original migration 135 as shipped at 34031b6190d, for testing upgrades from its persisted results.
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const candidates = yield* sql<{
    task_id: string;
    run_id: string;
    status: "completed" | "interrupted" | "cancelled" | "failed";
    completed_at: string;
    root_node: string;
    local_report_only: number;
  }>`
    SELECT a.task_id, r.run_id, r.status, r.completed_at,
      json_extract(r.payload_json, '$.rootNodeId') AS root_node,
      (a.action_mode = 'diagnose_only' OR (a.action_mode = 'fix_worktree_review'
        AND p.profile_id IS NOT NULL AND json_extract(p.models_json, '$.reviewModel') IS NULL))
        AND json_extract(p.policy_json, '$.autoWriteComment') = 0 AS local_report_only
    FROM issue_automation_tasks a
    JOIN orchestration_v2_projection_runs r
      ON r.run_id = a.primary_run_id AND r.thread_id = a.primary_thread_id
    LEFT JOIN issue_automation_profiles p ON p.profile_id = a.profile_id
    WHERE r.completed_at IS NOT NULL AND r.status IN ('completed','failed','interrupted','cancelled')
      AND a.review_run_id IS NULL AND a.review_thread_id IS NULL AND a.repair_of_task_id IS NULL
      AND a.comment_synced_at IS NULL AND a.state_synced_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_runs other
        WHERE other.thread_id = r.thread_id AND other.run_id <> r.run_id)
      AND ((a.stage = 'failed' AND a.diagnosis_report IS NULL AND a.last_error IN (
          'runModelTurn: 模型执行超时（超过 25 分钟）', 'runModelTurn: 模型会话以状态 failed 结束'))
        OR (a.stage = 'completed' AND r.status IN ('failed','cancelled','interrupted')
          AND json_extract(a.steps_json, '$[#-1].message') = '本地自动诊断与修复已完成，可在工作台预览并一键同步至平台'))
  `;
  for (const row of candidates) {
    const [final] = yield* sql<{ text: string }>`
      SELECT json_extract(m.payload_json, '$.text') AS text
      FROM orchestration_v2_projection_turn_items i JOIN orchestration_v2_projection_messages m
        ON m.message_id = json_extract(i.payload_json, '$.messageId') AND m.run_id = i.run_id
      WHERE i.run_id = ${row.run_id} AND i.type = 'assistant_message' AND i.status = 'completed'
        AND json_extract(i.payload_json, '$.phase') = 'final_answer' AND m.role = 'assistant'
        AND m.streaming = 0 AND trim(json_extract(m.payload_json, '$.text')) <> ''
      ORDER BY i.ordinal DESC LIMIT 1
    `;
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
