import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { connectorInstanceKey } from "../../issueAutomation/connectorInstanceKey.ts";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Older 139 inferred ownership from the web URL even when the MCP endpoint had changed.
  yield* sql`UPDATE issue_automation_tasks SET legacy_instance_key = NULL WHERE legacy_instance_key IS NOT NULL`;
  // A startup migration after the last connector update separates old in-flight authorizations and
  // task dispatches from subsequent tasks. Migration timestamps have only second precision.
  const connectors = yield* sql<{
    id: string;
    platform: string;
    mcpUrl: string;
    baseUrl: string;
    verifiedFrom: number | null;
  }>`
    SELECT connector_id AS id, platform, mcp_url AS mcpUrl, base_url AS baseUrl,
      (SELECT min(unixepoch(m.created_at)) + 1 FROM effect_sql_migrations m
       WHERE m.migration_id >= 124 AND unixepoch(m.created_at) > unixepoch(c.updated_at)) AS verifiedFrom
    FROM issue_automation_connectors c WHERE platform = 'zentao'
      AND mcp_url IS NOT NULL AND base_url <> ''`;
  for (const connector of connectors) {
    if (connector.verifiedFrom === null) continue;
    const key = connectorInstanceKey(connector);
    yield* sql`WITH conflicting AS MATERIALIZED (
        SELECT DISTINCT scope_id, issue_key, issue_url FROM issue_automation_tasks
        WHERE connector_id = ${connector.id} AND history_instance_key <> ${key}
          AND unixepoch(created_at) >= ${connector.verifiedFrom}
      ) UPDATE issue_automation_tasks AS old SET legacy_instance_key = ${key}
      WHERE old.connector_id = ${connector.id} AND old.platform = ${connector.platform}
        AND old.execution_json IS NULL AND unixepoch(old.created_at) >= ${connector.verifiedFrom}
        AND old.issue_url = ${connector.baseUrl} || '/bug-view-' || old.issue_key || '.html'
        AND NOT EXISTS (SELECT 1 FROM conflicting WHERE scope_id = old.scope_id
          AND issue_key = old.issue_key AND issue_url = old.issue_url)`;
  }
});
