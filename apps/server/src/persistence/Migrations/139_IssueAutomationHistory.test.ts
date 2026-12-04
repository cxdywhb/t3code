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
    const id = IssueAutomationConnectorId.make("tracker");
    const base = "https://example.test/zentao";
    const mcp = "https://mcp.example.test/";
    const key = "3c8b793fc4e31d78143386a7d8e90820d89b303990295625f0cb30eb8fb09c78";
    yield* sql`INSERT INTO issue_automation_connectors(connector_id,platform,name,base_url,mcp_url,status,updated_at)
      VALUES (${id},'zentao','Tracker',${base},${mcp},'connected','2026-12-01')`;
    for (const [task, url] of [
      ["old", base + "/bug-view-4.html"],
      ["unknown", "https://other.test/bug-view-4.html"],
    ]) {
      yield* sql`INSERT INTO issue_automation_tasks(task_id,connector_id,platform,scope_id,scope_name,issue_key,
        display_key,issue_title,issue_url,issue_status,trigger_kind,action_mode,stage,assigned_model_label,created_at,updated_at)
        VALUES(${task},${id},'zentao','7','Seven','4','#4','Old',${url},'active','manual','diagnose_only','failed','m','2026-11-01','2026-11-01')`;
    }
    yield* runMigrations();
    yield* sql`INSERT INTO issue_automation_tasks(task_id,connector_id,platform,scope_id,scope_name,issue_key,display_key,
      issue_title,issue_url,issue_status,trigger_kind,action_mode,stage,assigned_model_label,created_at,updated_at,execution_json)
      VALUES('retry',${id},'zentao','7','Seven','4','#4','Retry',${base + "/bug-view-4.html"},'active','manual','diagnose_only',
      'completed','m','2026-12-02','2026-12-02',json_object('instanceKey',${key},'autoWriteComment',json('false'),
      'reviewRequired',json('false'),'requiresWorkspaceSync',json('false')))`;
    const linked = yield* repo.listIssueTasks(id, "4", "7", key);
    assert.deepEqual(
      linked.map((task) => task.id),
      ["retry", "old"],
    );
    assert.isUndefined(linked[1]?.execution);
    const current = yield* repo.firstPass({ connectorId: id, scopeId: "7", instanceKey: key });
    assert.deepEqual([current.completed, current.total], [0, 1]);
    const all = yield* repo.firstPass({});
    assert.deepEqual([all.completed, all.total], [0, 2]);
  }).pipe(
    Effect.provide(
      Repository.layer.pipe(Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" }))),
    ),
  ),
);
