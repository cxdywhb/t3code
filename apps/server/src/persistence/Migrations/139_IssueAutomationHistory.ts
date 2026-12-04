import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { connectorInstanceKey } from "../../issueAutomation/connectorInstanceKey.ts";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // A historical association must never manufacture the execution policy used to authorize writes.
  yield* sql`ALTER TABLE issue_automation_tasks ADD COLUMN legacy_instance_key TEXT`;
  yield* sql`ALTER TABLE issue_automation_tasks ADD COLUMN history_instance_key TEXT AS
    (coalesce(json_extract(execution_json,'$.instanceKey'), legacy_instance_key))`;
  const connectors = yield* sql<{ id: string; platform: string; mcpUrl: string; baseUrl: string }>`
    SELECT connector_id AS id, platform, mcp_url AS mcpUrl, base_url AS baseUrl
    FROM issue_automation_connectors WHERE platform = 'zentao' AND binding_version = 0
      AND mcp_url IS NOT NULL AND base_url <> ''`;
  for (const connector of connectors) {
    const key = connectorInstanceKey(connector);
    yield* sql`WITH conflicting AS MATERIALIZED (
        SELECT DISTINCT scope_id, issue_key, issue_url FROM issue_automation_tasks
        WHERE connector_id = ${connector.id} AND history_instance_key <> ${key}
      ) UPDATE issue_automation_tasks AS old SET legacy_instance_key = ${key}
      WHERE old.connector_id = ${connector.id} AND old.platform = ${connector.platform}
        AND old.execution_json IS NULL
        AND old.issue_url = ${connector.baseUrl} || '/bug-view-' || old.issue_key || '.html'
        AND NOT EXISTS (SELECT 1 FROM conflicting WHERE scope_id = old.scope_id
          AND issue_key = old.issue_key AND issue_url = old.issue_url)`;
  }
  yield* sql`DROP INDEX idx_automation_first_attempt`;
  yield* sql`CREATE INDEX idx_automation_first_attempt ON issue_automation_tasks
    (connector_id, scope_id, issue_key, history_instance_key, created_at, task_id)`;
  yield* sql`CREATE INDEX idx_automation_history_page ON issue_automation_tasks(created_at DESC, task_id DESC)`;
});
