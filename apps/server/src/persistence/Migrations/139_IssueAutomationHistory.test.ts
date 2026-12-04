import { assert, it } from "@effect/vitest";
import { IssueAutomationConnectorId } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Repository from "../../issueAutomation/IssueAutomationRepository.ts";
import { runMigrations } from "../Migrations.ts";

it.effect("recovers attributable history without granting old tasks write permissions", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const repo = yield* Repository.IssueAutomationRepository;
    yield* runMigrations({ toMigrationInclusive: 135 });
    yield* sql`UPDATE effect_sql_migrations SET created_at = '2026-10-30 00:00:00' WHERE migration_id = 135`;
    const id = IssueAutomationConnectorId.make("tracker");
    const base = "https://example.test/zentao";
    const mcp = "https://mcp.example.test/";
    const key = "3c8b793fc4e31d78143386a7d8e90820d89b303990295625f0cb30eb8fb09c78";
    yield* sql`INSERT INTO issue_automation_connectors(connector_id,platform,name,base_url,mcp_url,status,updated_at)
      VALUES (${id},'zentao','Tracker',${base},${mcp},'connected','2026-10-01')`;
    for (const [task, url] of [
      ["old", base + "/bug-view-4.html"],
      ["unknown", "https://other.test/bug-view-4.html"],
    ]) {
      yield* sql`INSERT INTO issue_automation_tasks(task_id,connector_id,platform,scope_id,scope_name,issue_key,
        display_key,issue_title,issue_url,issue_status,trigger_kind,action_mode,stage,assigned_model_label,created_at,updated_at)
        VALUES(${task},${id},'zentao','7','Seven','4','#4','Old',${url},'active','manual','diagnose_only','failed','m','2026-11-01','2026-11-01')`;
    }
    yield* sql`INSERT INTO issue_automation_connectors(connector_id,platform,name,base_url,mcp_url,status,updated_at)
      VALUES ('rebound','zentao','Rebound',${base},'https://old-mcp.example.test/','connected','2026-10-01')`;
    for (const [task, created] of [
      ["before-rebind", "2026-11-01"],
      ["between-probe-and-confirmation", "2026-11-03T00:01:00Z"],
    ]) {
      yield* sql`INSERT INTO issue_automation_tasks(task_id,connector_id,platform,scope_id,scope_name,issue_key,display_key,
        issue_title,issue_url,issue_status,trigger_kind,action_mode,stage,assigned_model_label,created_at,updated_at)
        SELECT ${task},'rebound',platform,scope_id,scope_name,issue_key,display_key,issue_title,issue_url,issue_status,
          trigger_kind,action_mode,stage,assigned_model_label,${created},${created} FROM issue_automation_tasks WHERE task_id='old'`;
    }
    yield* sql`UPDATE issue_automation_connectors SET mcp_url=${mcp}, updated_at='2026-11-03' WHERE connector_id='rebound'`;
    yield* runMigrations({ toMigrationInclusive: 139 });
    // A server running the original 139 already persisted this inference using only the web URL.
    yield* sql`UPDATE issue_automation_tasks SET legacy_instance_key = ${key} WHERE connector_id='rebound'`;
    yield* runMigrations();
    assert.deepEqual(
      yield* sql`SELECT history_instance_key FROM issue_automation_tasks WHERE connector_id='rebound'`,
      [{ history_instance_key: null }, { history_instance_key: null }],
    );
    yield* sql`INSERT INTO issue_automation_tasks(task_id,connector_id,platform,scope_id,scope_name,issue_key,display_key,
      issue_title,issue_url,issue_status,trigger_kind,action_mode,stage,assigned_model_label,created_at,updated_at,execution_json)
      VALUES('retry',${id},'zentao','7','Seven','4','#4','Retry',${base + "/bug-view-4.html"},'active','manual','diagnose_only',
      'completed','m','2026-12-02','2026-12-02',json_object('instanceKey',${key},'autoWriteComment',json('false'),
      'reviewRequired',json('false'),'requiresWorkspaceSync',json('false')))`;
    yield* sql`INSERT INTO issue_automation_tasks(task_id,connector_id,platform,scope_id,scope_name,issue_key,display_key,
      issue_title,issue_url,issue_status,trigger_kind,action_mode,stage,assigned_model_label,created_at,updated_at,execution_json)
      SELECT 'retry-B','rebound',platform,scope_id,scope_name,issue_key,display_key,issue_title,issue_url,issue_status,
        trigger_kind,action_mode,stage,assigned_model_label,created_at,updated_at,execution_json FROM issue_automation_tasks WHERE task_id='retry'`;
    const rebound = yield* repo.firstPass({
      connectorId: IssueAutomationConnectorId.make("rebound"),
      scopeId: "7",
      instanceKey: key,
    });
    assert.deepEqual([rebound.completed, rebound.total], [1, 1]);
    const linked = yield* repo.listIssueTasks(id, "4", "7", key);
    assert.deepEqual(
      linked.map((task) => task.id),
      ["retry", "old"],
    );
    assert.isUndefined(linked[1]?.execution);
    const current = yield* repo.firstPass({ connectorId: id, scopeId: "7", instanceKey: key });
    assert.deepEqual([current.completed, current.total], [0, 1]);
    const all = yield* repo.firstPass({ connectorId: id });
    assert.deepEqual([all.completed, all.total], [0, 2]);
  }).pipe(
    Effect.provide(
      Repository.layer.pipe(Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" }))),
    ),
  ),
);
