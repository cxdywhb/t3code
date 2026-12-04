import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const exists =
    yield* sql`SELECT 1 FROM pragma_table_info('issue_automation_tasks') WHERE name = 'workspace_sync_json'`;
  if (exists.length) return;
  yield* sql`ALTER TABLE issue_automation_tasks ADD COLUMN workspace_sync_json TEXT`;
});
