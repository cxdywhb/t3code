import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const threads = yield* sql<{
    readonly thread_id: string;
    readonly title: string;
    readonly display_key: string;
    readonly issue_title: string;
    readonly trigger_kind: string;
    readonly action_mode: string;
  }>`
    SELECT * FROM (
      SELECT t.thread_id, t.title, a.display_key, a.issue_title, a.trigger_kind, a.action_mode,
        ROW_NUMBER() OVER (PARTITION BY t.thread_id ORDER BY a.created_at, a.task_id) AS attempt
      FROM issue_automation_tasks a
      JOIN orchestration_v2_projection_threads t ON t.thread_id = a.primary_thread_id
      WHERE t.title LIKE '[自动诊断] %' AND json_extract(t.payload_json, '$.titleRenamed') IS NOT 1
    ) WHERE attempt = 1
  `;
  // Retries can reuse a thread. Its original task owns the generated title.
  for (const thread of threads) {
    const suffix = `${thread.display_key} ${thread.issue_title.slice(0, 60)}`.trimEnd();
    if (thread.title !== `[自动诊断] ${suffix}`) continue;
    const trigger = thread.trigger_kind === "poll" ? "自动" : "手动";
    const action = thread.action_mode === "diagnose_only" ? "诊断" : "修复";
    const title = `[${trigger}${action}] ${suffix}`;
    if (title === thread.title) continue;
    yield* sql`
      UPDATE orchestration_v2_projection_threads
      SET title = ${title}, payload_json = json_set(payload_json, '$.title', ${title})
      WHERE thread_id = ${thread.thread_id}
    `;
    yield* sql`
      UPDATE orchestration_events SET payload_json = json_set(payload_json, '$.title', ${title})
      WHERE aggregate_kind = 'thread' AND stream_id = ${thread.thread_id}
        AND application_event_version = 2 AND event_type LIKE 'thread.%'
        AND json_extract(payload_json, '$.id') = ${thread.thread_id}
        AND json_extract(payload_json, '$.title') = ${thread.title}
    `;
  }
});
