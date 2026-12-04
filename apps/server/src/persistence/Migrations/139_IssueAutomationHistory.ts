import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // A historical association must never manufacture the execution policy used to authorize writes.
  yield* sql`ALTER TABLE issue_automation_tasks ADD COLUMN legacy_instance_key TEXT`;
  yield* sql`ALTER TABLE issue_automation_tasks ADD COLUMN history_instance_key TEXT AS
    (coalesce(json_extract(execution_json,'$.instanceKey'), legacy_instance_key))`;
  yield* sql`DROP INDEX idx_automation_first_attempt`;
  yield* sql`CREATE INDEX idx_automation_first_attempt ON issue_automation_tasks
    (connector_id, scope_id, issue_key, history_instance_key, created_at, task_id)`;
  yield* sql`CREATE INDEX idx_automation_history_page ON issue_automation_tasks(created_at DESC, task_id DESC)`;
});
