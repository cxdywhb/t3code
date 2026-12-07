import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import correctOutcomes from "./135_IssueAutomationOutcomes.ts";

// Original 135 chose the last explicit final irrespective of ownership. A matching older reply
// does not prove provenance when someone has edited the saved report to the same text.
export const isUntouchedSecondaryReport = (
  sql: SqlClient.SqlClient,
  includeDelegated: boolean,
  source: "legacy" | "original" | "original-with-later-runs" = "legacy",
) => sql`a.repair_confirmed_at IS NULL AND a.workspace_sync_json IS NULL
      AND a.comment_synced_at IS NULL AND a.state_synced_at IS NULL AND a.review_run_id IS NULL AND a.review_thread_id IS NULL
      AND a.repair_of_task_id IS NULL AND json_extract(a.steps_json, '$[#-1].at') = a.updated_at
      AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_runs r
        WHERE r.thread_id = a.primary_thread_id AND r.run_id <> a.primary_run_id
          AND (${source === "original-with-later-runs" ? 0 : 1} OR r.ordinal <= (
            SELECT bound.ordinal FROM orchestration_v2_projection_runs bound WHERE bound.run_id = a.primary_run_id)))
      AND EXISTS (SELECT 1 FROM orchestration_v2_projection_turn_items i
        JOIN orchestration_v2_projection_messages m ON m.message_id = json_extract(i.payload_json, '$.messageId')
          AND m.run_id = i.run_id
        WHERE i.run_id = a.primary_run_id AND i.thread_id = a.primary_thread_id AND i.type = 'assistant_message'
          AND json_extract(m.payload_json,'$.text') = a.diagnosis_report
          AND ((${source === "legacy" ? 1 : 0} AND json_extract(i.payload_json,'$.phase') IS NULL)
            OR i.turn_item_id = (
              SELECT old.turn_item_id FROM orchestration_v2_projection_turn_items old
              JOIN orchestration_v2_projection_messages msg ON msg.message_id = json_extract(old.payload_json,'$.messageId')
                AND msg.run_id = old.run_id
              WHERE old.run_id = a.primary_run_id AND old.type = 'assistant_message' AND old.status = 'completed'
                AND json_extract(old.payload_json,'$.phase') = 'final_answer' AND msg.role = 'assistant'
                AND msg.streaming = 0 AND trim(json_extract(msg.payload_json,'$.text')) <> ''
              ORDER BY old.ordinal DESC LIMIT 1))
          AND (
            json_extract(i.payload_json,'$.delivery') = 'async' OR (${includeDelegated ? 1 : 0} AND EXISTS (
              SELECT 1 FROM orchestration_v2_projection_nodes n
              JOIN orchestration_v2_projection_runs r ON r.run_id = n.run_id
              WHERE n.node_id = i.node_id AND n.run_id = i.run_id AND n.root_node_id = json_extract(r.payload_json,'$.rootNodeId')
                AND (n.kind = 'subagent' OR (n.kind = 'assistant_message' AND n.parent_node_id IS NOT NULL AND n.parent_node_id <> n.root_node_id))
            ))))`;

export const correctFinalReports = Effect.fn("IssueAutomation.correctFinalReports")(function* (
  includeDelegated: boolean,
) {
  const sql = yield* SqlClient.SqlClient;
  // A generated report can be withdrawn only while both its text and the task are untouched.
  yield* sql`UPDATE issue_automation_tasks AS a
    SET stage = 'needs_human', diagnosis_report = NULL,
      steps_json = json_insert(steps_json, '$[#]', json_object('at', updated_at, 'stage', 'needs_human',
        'message', '模型轮次已结束，但没有可核实的最终报告，请检查关联会话。'))
    WHERE stage IN ('needs_human','completed')
      AND json_extract(steps_json, '$[#-1].message') IN (
        '历史结果校正：已从原模型轮次恢复最终报告。', '历史结果校正：已恢复最终报告，请核实后续审查或写回。')
      AND ${isUntouchedSecondaryReport(sql, includeDelegated)}`;
  yield* correctOutcomes;
});

export default correctFinalReports(false);
