import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE issue_automation_connectors ADD COLUMN binding_version INTEGER NOT NULL DEFAULT 0`;
  yield* sql`UPDATE issue_automation_connectors SET binding_version = 1 WHERE connector_id IN
    (SELECT connector_id FROM issue_automation_profiles WHERE requires_rebind = 1)`;
  yield* sql`DROP INDEX idx_automation_first_attempt`;
  yield* sql`CREATE INDEX idx_automation_first_attempt ON issue_automation_tasks
    (connector_id, scope_id, issue_key, json_extract(execution_json,'$.instanceKey'), created_at, task_id)`;
});
