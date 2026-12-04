import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import {
  finalReportForRun,
  hasVerifiedReportEvidence,
  type ReportRun,
} from "./135_IssueAutomationOutcomes.ts";
import { isUntouchedSecondaryReport } from "./138_IssueAutomationFinalReports.ts";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tasks = yield* sql<ReportRun & { task_id: string; can_restore: number }>`
    SELECT a.task_id, r.run_id, r.provider, r.status, json_extract(r.payload_json, '$.rootNodeId') AS root_node,
      ${hasVerifiedReportEvidence(sql)} AS can_restore
    FROM issue_automation_tasks a
    JOIN orchestration_v2_projection_runs r ON r.run_id = a.primary_run_id AND r.thread_id = a.primary_thread_id
    WHERE a.completed_at = r.completed_at AND json_extract(a.steps_json, '$[#-1].stage') = a.stage
      AND ((a.stage = 'failed' AND r.status = 'failed'
          AND json_extract(a.steps_json, '$[#-1].message') = '历史结果校正：' || a.last_error)
        OR (a.stage = 'cancelled' AND r.status IN ('cancelled','interrupted') AND a.last_error IS NULL
          AND json_extract(a.steps_json, '$[#-1].message') = '历史结果校正：原模型轮次已中止。'))
      AND ${isUntouchedSecondaryReport(sql, true)}
  `;
  for (const task of tasks) {
    const [report] = task.can_restore ? yield* finalReportForRun(sql, task) : [];
    yield* sql`UPDATE issue_automation_tasks SET diagnosis_report = ${report?.text ?? null} WHERE task_id = ${task.task_id}`;
  }
});
