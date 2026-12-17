// oxlint-disable effecttsgo/node-builtin-import -- The fixture exercises evidence files in an isolated temporary directory.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { makeEvidenceInputs, pruneIssueEvidence } from "./IssueEvidenceStorage.ts";

it.effect(
  "discards partial downloads and expires settled evidence while preserving resumable inputs",
  () =>
    Effect.gen(function* () {
      const state = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
      const root = NodePath.join(state, "issue-automation-assets");
      const task = "b320fb48-c87b-4f22-8650-910ed278f402";
      let partial = "";
      yield* Effect.gen(function* () {
        partial = yield* makeEvidenceInputs(state, task);
        yield* Effect.promise(() =>
          NodeFSP.writeFile(NodePath.join(partial, "first.log"), "first"),
        );
        return yield* Effect.fail("second download failed");
      }).pipe(Effect.scoped, Effect.ignore);
      expect(yield* Effect.promise(() => NodeFSP.readdir(NodePath.join(root, task)))).toEqual([]);
      const kept = yield* makeEvidenceInputs(state, task).pipe(Effect.scoped);
      const keepCache = NodePath.join(root, "feedback", "a".repeat(64));
      const dropCache = NodePath.join(root, "feedback", "b".repeat(64));
      const pending = NodePath.join(root, "feedback", "c".repeat(64));
      const now = Date.UTC(2026, 1, 1);
      yield* Effect.promise(async () => {
        for (const dir of [keepCache, dropCache, pending]) {
          await NodeFSP.mkdir(dir, { recursive: true });
          await NodeFSP.writeFile(
            NodePath.join(dir, "export.json"),
            JSON.stringify(dir === pending ? { taskId: "42" } : { taskId: "42", file: "ok.log" }),
          );
          if (dir !== pending) await NodeFSP.writeFile(NodePath.join(dir, "ok.log"), "data");
          await NodeFSP.utimes(dir, 0, 0);
        }
        await NodeFSP.utimes(NodePath.dirname(kept), 0, 0);
        await pruneIssueEvidence(state, new Set([NodePath.join(root, task), keepCache]), now);
        await NodeFSP.access(kept);
        await NodeFSP.access(NodePath.join(keepCache, "ok.log"));
        await NodeFSP.access(NodePath.join(pending, "export.json"));
        expect(
          JSON.parse(await NodeFSP.readFile(NodePath.join(dropCache, "export.json"), "utf8")),
        ).toEqual({ taskId: "42" });
        await expect(NodeFSP.access(NodePath.join(dropCache, "ok.log"))).rejects.toMatchObject({
          code: "ENOENT",
        });
        await pruneIssueEvidence(state, new Set(), now);
        await expect(NodeFSP.access(kept)).rejects.toMatchObject({ code: "ENOENT" });
      });
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
