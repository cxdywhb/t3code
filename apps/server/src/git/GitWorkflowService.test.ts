import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as FileSystem from "effect/FileSystem";

import * as ServerConfig from "../config.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as GitManager from "./GitManager.ts";
import * as GitWorkflowService from "./GitWorkflowService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("GitWorkflowService", (it) => {
  it.effect("finds a name among the refs of every namespace", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-ref-named-" });
      const workflow = yield* GitWorkflowService.GitWorkflowService;
      const driver = yield* GitVcsDriver.GitVcsDriver;
      for (const args of [
        ["init", "-b", "main"],
        ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "--allow-empty", "-m", "init"],
        ["update-ref", "refs/remotes/upstream/feature/topic", "HEAD"],
        ["symbolic-ref", "refs/remotes/origin/alias", "refs/heads/main"],
        ["update-ref", "refs/mirror/origin/mirrored", "HEAD"],
      ]) {
        yield* driver.execute({ operation: "test.setupRepo", cwd, args });
      }
      const found = yield* Effect.forEach(
        ["main", "feature/topic", "alias", "mirrored", "t3/renamed", "feature/*"],
        (refName) => workflow.hasRefNamed({ cwd, refName }),
      );
      assert.deepEqual(found, [true, true, true, true, false, false]);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        GitWorkflowService.layer.pipe(
          Layer.provide(
            Layer.mock(VcsDriverRegistry.VcsDriverRegistry)({
              resolve: () => Effect.succeed({ kind: "git" } as VcsDriverRegistry.VcsDriverHandle),
            }),
          ),
          Layer.provide(Layer.mock(GitManager.GitManager)({})),
          Layer.provideMerge(GitVcsDriver.layer),
          Layer.provideMerge(VcsProcess.layer),
          Layer.provideMerge(
            ServerConfig.layerTest(process.cwd(), { prefix: "t3-ref-named-" }).pipe(
              Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
            ),
          ),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
  );

  it.effect("commits only the repair and publishes a verified isolated conflict resolution", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-repair-sync-" });
      const cwd = `${dir}/root`;
      const source = `${dir}/repair`;
      yield* fs.makeDirectory(cwd);
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const workflow = yield* GitWorkflowService.GitWorkflowService;
      const git = (args: string[]) =>
        driver
          .execute({ operation: "repair.test", cwd, args })
          .pipe(Effect.map((r) => r.stdout.trimEnd()));
      yield* git(["init", "-b", "main"]);
      yield* git(["config", "user.name", "Test"]);
      yield* git(["config", "user.email", "test@example.com"]);
      yield* fs.writeFileString(`${cwd}/file`, "original\n");
      yield* git(["add", "file"]);
      yield* git(["commit", "-m", "original"]);
      const base = yield* workflow.resolveRepairBase(cwd, "HEAD");
      yield* git(["worktree", "add", "-b", "fix/issue", source, base]);
      yield* fs.writeFileString(`${source}/file`, "fixed\n");
      yield* fs.writeFile(`${source}/new.bin`, Uint8Array.from([0, 1, 255]));
      const repair = yield* workflow.prepareWorkspaceRepair(
        cwd,
        source,
        "fix/issue",
        base,
        "fix issue",
      );
      assert.isNotNull(repair);
      const sync = (branch: string, confirmed = false) =>
        workflow.syncWorkspaceRepair(
          cwd,
          { branch, base, repair: repair!, status: "pending" },
          "fix issue",
          confirmed,
        );
      assert.equal((yield* sync("main")).status, "pending");
      assert.equal(yield* git(["rev-parse", "HEAD"]), base);
      yield* git(["switch", "-c", "feature"]);
      assert.equal((yield* sync("main", true)).status, "pending");
      yield* fs.writeFileString(`${cwd}/unrelated`, "staged");
      yield* git(["add", "unrelated"]);
      yield* fs.writeFileString(`${cwd}/unrelated`, "unstaged");
      yield* fs.writeFileString(`${cwd}/file`, "my local edit");
      const waiting = yield* sync("feature");
      if (!("waitingOn" in waiting) || !waiting.waitingOn)
        return assert.fail("expected busy files");
      assert.isTrue(
        yield* workflow.repairPathsBusy(cwd, waiting.waitingOn.head, waiting.waitingOn.tree),
      );
      assert.equal(yield* fs.readFileString(`${cwd}/file`), "my local edit");
      assert.equal(yield* git(["rev-parse", "HEAD"]), base);
      yield* git(["restore", "--", "file"]);
      assert.isFalse(
        yield* workflow.repairPathsBusy(cwd, waiting.waitingOn.head, waiting.waitingOn.tree),
      );
      assert.equal((yield* sync("feature")).status, "committed");
      assert.deepEqual(yield* fs.readFile(`${cwd}/new.bin`), Uint8Array.from([0, 1, 255]));
      assert.equal(yield* git(["diff", "--name-only", "HEAD^", "HEAD"]), "file\nnew.bin");
      assert.equal(yield* git(["show", ":unrelated"]), "staged");
      assert.equal(yield* fs.readFileString(`${cwd}/unrelated`), "unstaged");
      const published = yield* git(["rev-parse", "HEAD"]);
      const staleProof = yield* workflow.syncWorkspaceRepair(
        cwd,
        { branch: "feature", base, repair: repair!, status: "pending", requireValidatedBase: true },
        "fix issue",
        false,
      );
      assert.equal(staleProof.status, "pending");
      assert.isTrue("requiresConfirmation" in staleProof && staleProof.requiresConfirmation);
      const staleApproval = yield* workflow.syncWorkspaceRepair(
        cwd,
        { branch: "feature", base, repair: repair!, status: "pending" },
        "fix issue",
        true,
        base,
      );
      assert.equal(staleApproval.status, "pending");
      assert.isTrue("requiresConfirmation" in staleApproval && staleApproval.requiresConfirmation);
      assert.equal(
        "confirmationHead" in staleApproval && staleApproval.confirmationHead,
        published,
      );
      assert.equal((yield* sync("feature", true)).status, "committed");
      assert.equal(yield* git(["rev-parse", "HEAD"]), published);
      yield* git(["remote", "add", "origin", cwd]);
      yield* git(["update-ref", "refs/remotes/origin/feature", base]);
      yield* git(["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/feature"]);
      assert.equal((yield* sync("feature")).status, "pending");
      yield* git(["switch", "main"]);
      const pendingMain = yield* sync("main", true);
      assert.equal(pendingMain.status, "pending");
      assert.include(pendingMain.message, "暂存");
      assert.equal(yield* git(["show", ":unrelated"]), "staged");
      assert.equal(yield* fs.readFileString(`${cwd}/unrelated`), "unstaged");
      yield* git(["stash", "push", "--", "unrelated"]);
      assert.equal((yield* sync("main", true)).status, "committed");
      yield* git(["stash", "pop", "--index"]);
      yield* git(["switch", "-c", "diverged", base]);
      yield* fs.writeFileString(`${cwd}/file`, "other commit\n");
      yield* git(["restore", `--source=${repair}`, "--staged", "--worktree", "--", "new.bin"]);
      yield* git(["commit", "--only", "-m", "other", "--", "file", "new.bin"]);
      const outcome = yield* sync("diverged");
      assert.equal(outcome.status, "pending");
      if (!("conflict" in outcome) || !outcome.conflict) return assert.fail("expected conflict");
      const { conflict } = outcome;
      assert.deepEqual(conflict.paths, ["file"]);
      const resolver = `${dir}/resolution`;
      yield* git(["worktree", "add", "-b", "fix/resolve", resolver, conflict.start]);
      assert.equal(yield* fs.readFileString(`${cwd}/file`), "other commit\n");
      assert.equal(yield* git(["ls-files", "-u"]), "");
      const finish = () =>
        workflow.finishRepairResolution(cwd, resolver, "fix/resolve", conflict, "resolve");
      assert.equal((yield* Effect.result(finish()))._tag, "Failure");
      yield* fs.writeFileString(`${resolver}/file`, "other commit\n");
      const dropped = yield* Effect.flip(finish());
      assert.include(dropped.detail, "丢弃了全部修复");
      assert.equal(yield* git(["rev-parse", "HEAD"]), conflict.head);
      yield* fs.writeFileString(`${resolver}/file`, "other commit and repair\n");
      const combined = yield* finish();
      const ready = {
        branch: "diverged",
        base: conflict.head,
        repair: combined,
        status: "pending" as const,
      };
      assert.equal(
        (yield* workflow.syncWorkspaceRepair(cwd, ready, "resolved repair", false)).status,
        "committed",
      );
      assert.equal(yield* fs.readFileString(`${cwd}/file`), "other commit and repair\n");
      assert.deepEqual(yield* fs.readFile(`${cwd}/new.bin`), Uint8Array.from([0, 1, 255]));
      assert.equal(yield* git(["show", ":unrelated"]), "staged");
      assert.equal(yield* fs.readFileString(`${cwd}/unrelated`), "unstaged");
      yield* git(["restore", "--staged", "--", "unrelated"]);
      yield* git(["switch", "-c", "reverted", repair!]);
      assert.equal((yield* sync("reverted", true)).status, "committed");
      yield* git(["revert", "--no-edit", repair!]);
      assert.isFalse(
        yield* workflow.containsWorkspaceRepair(cwd, {
          branch: "reverted",
          base,
          repair: repair!,
          status: "committed",
        }),
      );
      const reverted = yield* git(["rev-parse", "HEAD"]);
      assert.equal((yield* sync("reverted", true)).status, "pending");
      assert.equal(yield* git(["rev-parse", "HEAD"]), reverted);
      yield* fs.writeFileString(`${cwd}/clean-merge`, "inherited whitespace \n");
      yield* git(["add", "clean-merge"]);
      yield* git([
        "commit",
        "--only",
        "-m",
        "clean portion of historical merge",
        "--",
        "clean-merge",
      ]);
      const start = yield* git(["rev-parse", "HEAD"]);
      const isolated = `${dir}/other-resolution`;
      yield* git(["worktree", "add", "-b", "fix/narrow-check", isolated, start]);
      yield* fs.writeFileString(`${isolated}/file`, "verified resolution\n");
      const narrow = yield* workflow.finishRepairResolution(
        cwd,
        isolated,
        "fix/narrow-check",
        { head: reverted, start, paths: ["file"] },
        "resolve file",
      );
      assert.notEqual(narrow, start);
      yield* fs.writeFileString(`${resolver}/extraneous`, "unrelated");
      assert.equal((yield* Effect.result(finish()))._tag, "Failure");
    }).pipe(
      Effect.scoped,
      Effect.provide(
        GitWorkflowService.layer.pipe(
          Layer.provide(Layer.mock(VcsDriverRegistry.VcsDriverRegistry)({})),
          Layer.provide(Layer.mock(GitManager.GitManager)({})),
          Layer.provideMerge(GitVcsDriver.layer),
          Layer.provideMerge(VcsProcess.layer),
          Layer.provideMerge(
            ServerConfig.layerTest(process.cwd(), { prefix: "t3-repair-sync-" }).pipe(
              Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
            ),
          ),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
  );

  it.effect("removes a worktree of a project the registry cannot resolve, such as a bare one", () =>
    Effect.gen(function* () {
      const workflow = yield* GitWorkflowService.GitWorkflowService;
      yield* workflow.removeWorktree({ cwd: "/repo.git", path: "/wt/feature", force: true });
    }).pipe(
      Effect.provide(
        GitWorkflowService.layer.pipe(
          Layer.provide(
            Layer.mock(VcsDriverRegistry.VcsDriverRegistry)({
              resolve: () => Effect.die("a bare repository has no work tree to resolve"),
            }),
          ),
          Layer.provide(Layer.mock(GitManager.GitManager)({})),
          Layer.provide(
            Layer.mock(GitVcsDriver.GitVcsDriver)({
              removeWorktree: () => Effect.void,
            }),
          ),
        ),
      ),
    ),
  );

  it.effect("reads no HEAD path from a removed worktree without spawning Git", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const parent = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-removed-wt-" });
      const removed = `${parent}/removed`;
      const workflow = yield* GitWorkflowService.GitWorkflowService;
      assert.strictEqual(yield* workflow.headPath(removed), null);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        GitWorkflowService.layer.pipe(
          Layer.provide(Layer.mock(VcsDriverRegistry.VcsDriverRegistry)({})),
          Layer.provide(Layer.mock(GitManager.GitManager)({})),
          Layer.provide(
            Layer.mock(GitVcsDriver.GitVcsDriver)({
              execute: (input) => Effect.die(`spawned Git in ${input.cwd}`),
            }),
          ),
        ),
      ),
    ),
  );
});
