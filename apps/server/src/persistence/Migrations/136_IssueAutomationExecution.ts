import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import correctOutcomes from "./135_IssueAutomationOutcomes.ts";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE issue_automation_tasks ADD COLUMN execution_json TEXT`;
  yield* sql`ALTER TABLE issue_automation_profiles ADD COLUMN requires_rebind INTEGER NOT NULL DEFAULT 0`;
  yield* sql`CREATE INDEX idx_automation_first_attempt ON issue_automation_tasks
    (connector_id, scope_id, issue_key, created_at, task_id)`;
  yield* sql`CREATE INDEX idx_automation_waiting_sync ON issue_automation_tasks(task_id)
    WHERE stage = 'needs_human' AND json_type(workspace_sync_json, '$.waitingOn') = 'object'`;
  yield* sql`UPDATE issue_automation_tasks SET stage = 'needs_human',
      steps_json = json_insert(steps_json, '$[#]', json_object('at', updated_at, 'stage', 'needs_human',
        'message', '历史结果校正：已恢复最终报告，请核实后续审查或写回。'))
    WHERE stage = 'completed' AND diagnosis_report IS NOT NULL AND repair_confirmed_at IS NULL
      AND comment_synced_at IS NULL AND state_synced_at IS NULL AND workspace_sync_json IS NULL
      AND json_extract(steps_json, '$[#-1].message') = '历史结果校正：已从原模型轮次恢复最终报告。'
      AND json_extract(steps_json, '$[#-1].at') = updated_at
      AND NOT EXISTS (SELECT 1 FROM json_each(steps_json) step WHERE action_mode = 'diagnose_only'
        AND json_extract(step.value,'$.message') = '已在原会话完成诊断')`;
  yield* correctOutcomes;
});
