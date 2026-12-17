import { IssueAutomationConnectorId, IssueAutomationProfileId } from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as Sqlite from "../persistence/Sqlite.ts";
import * as Repository from "./IssueAutomationRepository.ts";

it.effect("aggregates the original attempt beyond the 1,000-row snapshot", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const repo = yield* Repository.IssueAutomationRepository;
    yield* sql`WITH RECURSIVE attempts(n) AS (VALUES (0) UNION ALL SELECT n+1 FROM attempts WHERE n<1001)
      INSERT INTO issue_automation_tasks(task_id,connector_id,platform,scope_id,scope_name,issue_key,display_key,issue_title,
        issue_url,issue_status,trigger_kind,action_mode,stage,assigned_model_label,created_at,updated_at)
      SELECT printf('%05d',n),'tracker','zentao','7','Seven','4','#4','Issue','https://example.test','active','manual','diagnose_only',
        CASE n WHEN 0 THEN 'completed' ELSE 'failed' END,'model',
        CASE n WHEN 0 THEN '2026-11-01T00:00:00.000Z' ELSE '2026-12-01T00:00:00.000Z' END,
        CASE n WHEN 0 THEN '2026-11-01T00:00:00.000Z' ELSE '2026-12-01T00:00:00.000Z' END FROM attempts`;
    yield* sql`INSERT INTO issue_automation_connectors(connector_id,platform,name,base_url,status,updated_at)
      VALUES ('tracker','zentao','Tracker','https://example.test','connected','2026-12-01')`;
    const tracker = IssueAutomationConnectorId.make("tracker");
    const pollTask = repo.getPollTask(tracker, "7", "4", "B");
    const resume = () => repo.hasPendingResume(IssueAutomationProfileId.make("rule"), "B");
    yield* sql`UPDATE issue_automation_tasks SET stage='paused', profile_id='rule' WHERE task_id='00000'`;
    expect(yield* pollTask).toBeUndefined();
    expect(yield* resume()).toBe(false);
    yield* sql`UPDATE issue_automation_tasks SET legacy_instance_key='B' WHERE task_id='00000'`;
    expect(yield* pollTask).toMatchObject({ id: "00000", stage: "paused" });
    expect(yield* resume()).toBe(true);
    yield* sql`UPDATE issue_automation_tasks SET legacy_instance_key='B' WHERE task_id='00001'`;
    yield* sql`UPDATE issue_automation_tasks SET stage='needs_human', workspace_sync_json='{"status":"committed","commentAfterCommit":true}' WHERE task_id='00000'`;
    expect(yield* pollTask).toMatchObject({ id: "00000", stage: "needs_human" });
    yield* sql`UPDATE issue_automation_tasks SET workspace_sync_json=NULL, legacy_instance_key=NULL WHERE task_id IN ('00000','00001')`;
    yield* sql`UPDATE issue_automation_tasks SET stage='completed', legacy_instance_key=NULL WHERE task_id='00000'`;
    const completedPage = yield* repo.firstPass({
      scopeId: "7",
      historyPage: { index: 0, stages: ["completed"] },
    });
    expect(completedPage.history?.map((task) => task.id)).toEqual(["00000"]);
    const lastFailedPage = yield* repo.firstPass({
      scopeId: "7",
      historyPage: { index: 20, stages: ["failed"] },
    });
    expect(lastFailedPage.history?.map((task) => task.id)).toEqual(["00001"]);
    yield* sql`UPDATE issue_automation_tasks SET display_key='#Other', scope_id='8', scope_name='Eight' WHERE task_id='00001'`;
    const criteria = {
      keyword: "#other",
      project: { connectorId: tracker, scopeId: "8", instanceKey: null },
    };
    const searched = yield* repo.history({ ...criteria, page: { index: 0, stages: ["failed"] } });
    expect(searched.tasks?.map((task) => task.id)).toEqual(["00001"]);
    expect(searched.stageCounts).toBeUndefined();
    expect((yield* repo.history(criteria)).stageCounts).toEqual([{ stage: "failed", count: 1 }]);
    const projects = (yield* repo.firstPass({ includeHistoryProjects: true })).projects;
    expect(projects?.map((project) => project.scopeId).sort()).toEqual(["7", "8"]);
    yield* sql`UPDATE issue_automation_tasks SET display_key='#4', scope_id='7',scope_name='Seven' WHERE task_id='00001'`;
    const visible = yield* repo.listTasks();
    expect(visible.length).toBe(1000);
    expect(visible.every((task) => task.isRepeatAttempt)).toBe(true);
    expect(yield* repo.firstPass({ scopeId: "7" })).toMatchObject({
      total: 1,
      completed: 1,
      stageCounts: [
        { stage: "completed", count: 1 },
        { stage: "failed", count: 1001 },
      ],
    });
    expect(yield* repo.firstPass({ since: "2026-12-01T00:00:00.000Z" })).toMatchObject({
      total: 0,
      completed: 0,
    });
    expect(yield* repo.firstPass({ scopeId: "8" })).toMatchObject({ total: 0, completed: 0 });
    yield* sql`UPDATE issue_automation_tasks SET execution_json = json_object('instanceKey',
      CASE WHEN task_id='00000' THEN 'A' ELSE 'B' END, 'autoWriteComment', json('false'),
      'reviewRequired', json('false'), 'requiresWorkspaceSync', json('false'))`;
    const firstB = (yield* repo.listTasks(1002)).find((task) => task.id === "00001");
    expect(firstB).toBeDefined();
    expect(firstB?.isRepeatAttempt).toBeUndefined();
    expect(yield* repo.firstPass({ scopeId: "7" })).toMatchObject({ total: 2, completed: 1 });
    expect(yield* repo.firstPass({ scopeId: "7", instanceKey: "B" })).toMatchObject({
      total: 1,
      completed: 0,
    });
    const plan = yield* sql<{
      detail: string;
    }>`EXPLAIN QUERY PLAN SELECT 1 FROM issue_automation_tasks
      WHERE connector_id='tracker' AND scope_id='7' AND issue_key='4' AND history_instance_key='B' AND (created_at,task_id)<('2026-12-01','00300')`;
    expect(plan.some((row) => row.detail.includes("idx_automation_first_attempt"))).toBe(true);
    yield* sql`UPDATE issue_automation_tasks SET stage='completed' WHERE task_id='01001'`;
    expect(yield* pollTask).toMatchObject({ id: "01001", stage: "completed" });
    yield* sql`UPDATE issue_automation_tasks SET stage='needs_human',
      workspace_sync_json='{"status":"pending"}' WHERE task_id='00003'`;
    expect(yield* pollTask).toMatchObject({ id: "00003", stage: "needs_human" });
    yield* sql`UPDATE issue_automation_tasks SET workspace_sync_json=NULL WHERE task_id='00003'`;
    yield* sql`UPDATE issue_automation_tasks SET stage='enriching' WHERE task_id='00001'`;
    yield* sql`UPDATE issue_automation_tasks SET stage='paused' WHERE task_id='00002'`;
    expect(yield* pollTask).toMatchObject({ id: "00002", stage: "paused" });
    expect((yield* repo.listInterruptedTasks).map((task) => task.id)).toEqual(["00001"]);
    expect((yield* repo.activeEvidencePaths).map((row) => row.task_id)).toContain("00002");
    const waitingPlan = yield* sql<{
      detail: string;
    }>`EXPLAIN QUERY PLAN SELECT task_id FROM issue_automation_tasks
      WHERE stage='needs_human' AND json_type(workspace_sync_json,'$.waitingOn')='object'`;
    expect(waitingPlan.some((row) => row.detail.includes("idx_automation_waiting_sync"))).toBe(
      true,
    );
  }).pipe(Effect.provide(Repository.layer.pipe(Layer.provideMerge(Sqlite.layerMemory)))),
);
