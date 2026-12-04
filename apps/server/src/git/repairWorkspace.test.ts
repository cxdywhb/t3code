import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import * as ServerConfig from "../config.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { makeGitVcsDriverCore } from "../vcs/GitVcsDriverCore.ts";
import { makeRepairWorkspace } from "./repairWorkspace.ts";

const layer = GitVcsDriver.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-repair-races-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

it.effect.each([
  "branch switch",
  "earlier switch",
  "prepared switch",
  "ignored file",
  "untracked file",
  "ref lock",
  "sparse checkout",
  "unrelated staged edits",
  "unrelated staged edits after soft reset",
  "unrelated staged edits in new worktree",
  "open merge",
  "in-flight merge",
  "already in-flight merge",
  "in-flight resolve merge",
  "already in-flight resolve merge",
  "already in-flight reftable merge",
  "ref contention and edits",
  "reftable and SHA-256",
  "reftable cherry-pick",
  "lost commit reply",
] as const)("protects repair publication during %s", (race, ctx) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-repair-race-" });
    const source = `${dir}/source`;
    const target = `${dir}/target`;
    yield* fs.makeDirectory(source);
    const external = yield* GitVcsDriver.GitVcsDriver;
    const git = (cwd: string, args: string[]) =>
      external
        .execute({ operation: "repair.test", cwd, args })
        .pipe(Effect.map((r) => r.stdout.trimEnd()));
    const init = ["-c", "init.defaultRefFormat=files", "init", "-b", "fixture"];
    if (
      race === "reftable and SHA-256" ||
      race === "reftable cherry-pick" ||
      race === "already in-flight reftable merge"
    ) {
      const help = yield* external.execute({
        operation: "repair.test",
        cwd: source,
        args: ["init", "-h"],
        allowNonZeroExit: true,
      });
      if (!(help.stdout + help.stderr).includes("--ref-format"))
        return ctx.skip("Git has no reftable support");
      init.push("--ref-format=reftable", "--object-format=sha256");
    }
    yield* git(source, init);
    yield* git(source, ["config", "user.name", "Test"]);
    yield* git(source, ["config", "user.email", "test@example.com"]);
    yield* git(source, ["commit", "--allow-empty", "-m", "initial"]);
    const initial = yield* git(source, ["rev-parse", "HEAD"]);
    yield* fs.writeFileString(`${source}/.gitignore`, "ignored.bin\n");
    yield* fs.writeFileString(`${source}/notes`, "original notes\n");
    yield* git(source, ["add", "."]);
    yield* git(source, ["commit", "-m", "base"]);
    const base = yield* git(source, ["rev-parse", "HEAD"]);
    const file =
      race === "ignored file"
        ? "ignored.bin"
        : race === "sparse checkout"
          ? "excluded/added.txt"
          : "added.txt";
    if (race === "sparse checkout") yield* fs.makeDirectory(`${source}/excluded`);
    yield* fs.writeFileString(`${source}/${file}`, "repair\n");
    if (race === "ref contention and edits") {
      yield* fs.writeFileString(`${source}/second.txt`, "second repair\n");
      yield* git(source, ["add", "second.txt"]);
    }
    yield* git(source, ["add", "--force", file]);
    yield* git(source, ["commit", "-m", "repair"]);
    const repair = yield* git(source, ["rev-parse", "HEAD"]);
    yield* git(source, ["branch", "other", base]);
    const resolveMerge =
      race === "in-flight resolve merge" || race === "already in-flight resolve merge";
    const earlyMerge =
      race === "already in-flight merge" ||
      race === "already in-flight resolve merge" ||
      race === "already in-flight reftable merge";
    const inflightMerge = race === "in-flight merge" || earlyMerge || resolveMerge;
    if (race === "open merge" || inflightMerge) {
      yield* git(source, ["switch", "-c", "in-progress", base]);
      yield* fs.writeFileString(`${source}/merged-file`, "other merge\n");
      yield* git(source, ["add", "merged-file"]);
      yield* git(source, ["commit", "-m", "external change"]);
    }
    const freshWorktree = race === "unrelated staged edits in new worktree";
    yield* git(source, ["worktree", "add", "-b", "target", target, freshWorktree ? base : initial]);
    if (!freshWorktree) yield* git(target, ["merge", "--ff-only", base]);
    if (race === "sparse checkout")
      yield* git(target, ["sparse-checkout", "set", "--no-cone", "/notes", "/.gitignore"]);
    yield* git(target, ["update-index", "--split-index"]);
    const editNotes = Effect.gen(function* () {
      yield* fs.writeFileString(`${target}/notes`, "staged notes\n");
      yield* git(target, ["add", "notes"]);
      yield* fs.writeFileString(`${target}/notes`, "unstaged notes\n");
    });
    if (race !== "open merge" && !inflightMerge) yield* editNotes;
    const ambiguousStaging = freshWorktree || race === "unrelated staged edits after soft reset";
    const onlyStaged = race === "unrelated staged edits" || ambiguousStaging;
    if (onlyStaged) {
      yield* fs.writeFileString(`${target}/notes`, "staged notes\n");
      if (race === "unrelated staged edits after soft reset")
        yield* git(target, ["reset", "--soft", "HEAD"]);
      assert.equal(
        yield* git(target, ["rev-parse", "ORIG_HEAD"]),
        ambiguousStaging ? base : initial,
      );
      assert.equal(yield* git(target, ["diff", "--cached", "--name-status"]), "M\tnotes");
      assert.equal(yield* git(target, ["diff", "--name-status"]), "");
    }

    const hooks = `${dir}/hooks`;
    yield* fs.makeDirectory(hooks);
    yield* git(source, ["config", "core.hooksPath", hooks]);
    yield* fs.writeFileString(
      `${hooks}/post-merge`,
      "#!/bin/sh\nprintf '%s' \"$1\" > merge-hook-argument\nexit 1\n",
    );
    yield* fs.chmod(`${hooks}/post-merge`, 0o755);
    const scope = yield* Effect.scope;
    const peerGate = `${hooks}/continue-peer`;
    const releasePeer = fs.writeFileString(peerGate, "").pipe(Effect.orDie);
    let finishPeer: Effect.Effect<void> | undefined;
    let peerSharedIndex: string | undefined;
    if (race === "prepared switch" || inflightMerge) {
      const hook = `${hooks}/${inflightMerge ? "post-index-change" : "reference-transaction"}`;
      const ready = inflightMerge
        ? "require('node:child_process').spawnSync('git', ['ls-files', '--error-unmatch', '--', 'merged-file']).status === 0"
        : "process.argv[2] === 'prepared'";
      yield* fs.writeFileString(
        hook,
        [
          "#!/usr/bin/env node",
          "const fs = require('node:fs');",
          "const gate = process.env.T3_TEST_PEER_GATE;",
          `if (gate && !fs.existsSync(gate) && ${ready}) {`,
          "  const watcher = fs.watch(__dirname, () => { if (fs.existsSync(gate)) watcher.close(); });",
          "  if (fs.existsSync(gate)) watcher.close();",
          "  else process.stderr.write('peer paused\\n');",
          "  setTimeout(() => process.exit(1), 8000).unref();",
          "}",
        ].join("\n"),
      );
      yield* fs.chmod(hook, 0o755);
      yield* Effect.addFinalizer(() => releasePeer);
    }
    const pausePeer = Effect.gen(function* () {
      const prepared = yield* Deferred.make<void>();
      const child = yield* external
        .execute({
          operation: "repair.test.pausedPeer",
          cwd: target,
          args: inflightMerge
            ? [
                "merge",
                "--no-ff",
                "--no-commit",
                ...(resolveMerge ? ["-s", "resolve"] : []),
                "in-progress",
              ]
            : ["switch", "other"],
          env: { T3_TEST_PEER_GATE: peerGate },
          timeoutMs: 10_000,
          progress: {
            onStderrLine: (line) =>
              line === "peer paused"
                ? Effect.asVoid(Deferred.succeed(prepared, undefined))
                : Effect.void,
          },
        })
        .pipe(Effect.forkIn(scope));
      yield* Effect.raceFirst(
        Deferred.await(prepared),
        Fiber.join(child).pipe(Effect.andThen(Effect.die("external Git never paused"))),
      );
      const admin = yield* git(target, ["rev-parse", "--absolute-git-dir"]);
      assert.isFalse(yield* fs.exists(`${admin}/index.lock`));
      if (inflightMerge) {
        peerSharedIndex = yield* git(target, ["rev-parse", "--shared-index-path"]);
        assert.isFalse(yield* fs.exists(`${admin}/MERGE_HEAD`));
        assert.equal(yield* git(target, ["show", ":merged-file"]), "other merge");
        if (resolveMerge || race === "already in-flight reftable merge")
          assert.isFalse(yield* fs.exists(`${admin}/AUTO_MERGE`));
        if (race === "already in-flight reftable merge")
          assert.isNotEmpty(yield* git(target, ["rev-parse", "--verify", "AUTO_MERGE"]));
      } else assert.isTrue(yield* fs.exists(`${admin}/HEAD.lock`));
      assert.equal(yield* git(target, ["symbolic-ref", "--short", "HEAD"]), "target");
      return releasePeer.pipe(Effect.andThen(Fiber.join(child)), Effect.asVoid, Effect.orDie);
    });
    const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
    let interleaved = false;
    const guarded = yield* makeGitVcsDriverCore().pipe(
      Effect.provideService(
        ChildProcessSpawner.ChildProcessSpawner,
        ChildProcessSpawner.make((command) =>
          Effect.gen(function* () {
            if (
              !inflightMerge &&
              finishPeer &&
              ChildProcess.isStandardCommand(command) &&
              command.args.includes("update-ref") &&
              command.args.includes("--stdin")
            ) {
              yield* finishPeer;
            }
            if (
              race === "ref contention and edits" &&
              ChildProcess.isStandardCommand(command) &&
              command.args.includes("update-ref") &&
              command.args.includes("--stdin")
            ) {
              yield* fs
                .writeFileString(`${target}/${file}`, "edited while publishing\n")
                .pipe(Effect.orDie);
            }
            if (
              !interleaved &&
              ChildProcess.isStandardCommand(command) &&
              (race === "earlier switch" ||
              race === "prepared switch" ||
              race === "open merge" ||
              inflightMerge ||
              race === "reftable cherry-pick" ||
              race === "ref lock" ||
              race === "ref contention and edits"
                ? command.args[0] === "commit-tree"
                : command.args.includes("merge") || command.args.includes("read-tree"))
            ) {
              interleaved = true;
              if (race === "prepared switch" || inflightMerge) {
                finishPeer = yield* pausePeer.pipe(Effect.orDie);
              } else if (race === "branch switch" || race === "earlier switch") {
                yield* external
                  .execute({
                    operation: "repair.test.switch",
                    cwd: target,
                    args: ["switch", "other"],
                    allowNonZeroExit: true,
                  })
                  .pipe(Effect.orDie);
              } else if (race === "reftable cherry-pick") {
                yield* git(target, ["update-ref", "CHERRY_PICK_HEAD", base]).pipe(Effect.orDie);
              } else if (race === "open merge") {
                yield* git(target, ["merge", "--no-ff", "--no-commit", "in-progress"]).pipe(
                  Effect.orDie,
                );
                yield* editNotes.pipe(Effect.orDie);
              } else if (race === "ref lock" || race === "ref contention and edits") {
                yield* fs
                  .writeFileString(`${source}/.git/refs/heads/target.lock`, "", { flag: "wx" })
                  .pipe(Effect.orDie);
              } else if (race === "ignored file" || race === "untracked file") {
                yield* fs
                  .writeFileString(`${target}/${file}`, "local contents\n")
                  .pipe(Effect.orDie);
              }
            }
            const handle = yield* delegate.spawn(command);
            if (
              race === "lost commit reply" &&
              ChildProcess.isStandardCommand(command) &&
              command.args.includes("update-ref") &&
              command.args.includes("--stdin")
            ) {
              return ChildProcessSpawner.makeHandle({
                ...handle,
                exitCode: handle.exitCode.pipe(Effect.as(ChildProcessSpawner.ExitCode(1))),
              });
            }
            return handle;
          }),
        ),
      ),
    );
    if (earlyMerge) {
      interleaved = true;
      finishPeer = yield* pausePeer;
    }
    const result = yield* makeRepairWorkspace(guarded, fs).syncWorkspaceRepair(
      target,
      { status: "pending", base, repair, branch: "target" },
      "publish repair",
      true,
    );

    if (inflightMerge && finishPeer) {
      assert.equal(yield* git(target, ["rev-parse", "--shared-index-path"]), peerSharedIndex);
      yield* finishPeer;
      assert.equal(
        yield* git(target, ["rev-parse", "MERGE_HEAD"]),
        yield* git(source, ["rev-parse", "in-progress"]),
      );
      assert.equal(yield* git(target, ["show", ":merged-file"]), "other merge");
      yield* git(target, ["merge", "--abort"]);
      assert.equal(result.status, "pending");
      if (race === "already in-flight reftable merge")
        assert.include(result.message, "未完成的 Git 操作");
      assert.equal(yield* git(target, ["rev-parse", "HEAD"]), base);
      assert.isFalse(yield* fs.exists(`${target}/${file}`));
      yield* editNotes;
    }
    if (ambiguousStaging) {
      assert.equal(result.status, "pending");
      assert.include(result.message, "暂存");
      assert.equal(yield* git(target, ["rev-parse", "HEAD"]), base);
      assert.equal(yield* git(target, ["show", ":notes"]), "staged notes");
      assert.equal(yield* fs.readFileString(`${target}/notes`), "staged notes\n");
      yield* git(target, ["restore", "--staged", "--", "notes"]);
      const retry = yield* makeRepairWorkspace(guarded, fs).syncWorkspaceRepair(
        target,
        { status: "pending", base, repair, branch: "target" },
        "publish repair",
        true,
      );
      assert.equal(retry.status, "committed");
      assert.equal(yield* git(target, ["show", ":notes"]), "original notes");
      assert.equal(yield* fs.readFileString(`${target}/notes`), "staged notes\n");
      assert.equal(yield* fs.readFileString(`${target}/${file}`), "repair\n");
      return;
    }
    assert.isTrue(interleaved);
    assert.equal(yield* git(target, ["rev-parse", "other"]), base);
    assert.equal(
      yield* git(target, ["symbolic-ref", "--short", "HEAD"]),
      race === "earlier switch" || race === "prepared switch" ? "other" : "target",
    );
    assert.equal(yield* git(target, ["show", ":notes"]), "staged notes");
    assert.equal(
      yield* fs.readFileString(`${target}/notes`),
      onlyStaged ? "staged notes\n" : "unstaged notes\n",
    );
    if (!inflightMerge) assert.isNotEmpty(yield* git(target, ["rev-parse", "--shared-index-path"]));
    if (
      race === "branch switch" ||
      race === "sparse checkout" ||
      onlyStaged ||
      race === "reftable and SHA-256" ||
      race === "lost commit reply"
    ) {
      assert.equal(result.status, "committed");
      assert.equal(yield* git(target, ["rev-parse", "ORIG_HEAD"]), base);
      assert.equal(yield* fs.readFileString(`${target}/merge-hook-argument`), "0");
      if (race === "sparse checkout") {
        assert.isFalse(yield* fs.exists(`${target}/${file}`));
        assert.equal(yield* git(target, ["ls-files", "-t", "--", file]), `S ${file}`);
      } else {
        assert.equal(yield* fs.readFileString(`${target}/${file}`), "repair\n");
      }
      assert.equal(yield* git(target, ["diff", "--name-only", base, "target"]), file);
    } else {
      assert.equal(result.status, "pending");
      assert.equal(yield* git(target, ["rev-parse", "target"]), base);
      assert.isFalse(yield* fs.exists(`${target}/merge-hook-argument`));
      if (race === "open merge") {
        assert.equal(
          yield* git(target, ["rev-parse", "MERGE_HEAD"]),
          yield* git(source, ["rev-parse", "in-progress"]),
        );
        assert.equal(yield* git(target, ["show", ":merged-file"]), "other merge");
        assert.isFalse(yield* fs.exists(`${target}/${file}`));
      } else if (race === "reftable cherry-pick") {
        assert.equal(yield* git(target, ["rev-parse", "CHERRY_PICK_HEAD"]), base);
        assert.isFalse(yield* fs.exists(`${target}/${file}`));
      } else if (race === "ref contention and edits") {
        assert.equal(yield* fs.readFileString(`${target}/${file}`), "edited while publishing\n");
        assert.isFalse(yield* fs.exists(`${target}/second.txt`));
      } else if (race === "prepared switch") {
        assert.equal(yield* git(source, ["rev-parse", "fixture"]), repair);
        assert.equal(yield* git(target, ["diff", "--cached", "--name-status"]), "M\tnotes");
        assert.isFalse(yield* fs.exists(`${target}/${file}`));
      } else if (race === "earlier switch" || race === "ref lock" || inflightMerge) {
        assert.isFalse(yield* fs.exists(`${target}/${file}`));
      } else {
        assert.isDefined(result.waitingOn);
        assert.equal(yield* fs.readFileString(`${target}/${file}`), "local contents\n");
      }
    }
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect.each(["files", "reftable"] as const)(
  "prepares and publishes repairs after a completed stash pop with %s refs",
  (backend, ctx) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-repair-stash-" });
      const target = `${dir}/target`;
      const source = `${dir}/fix`;
      const restoredFile = "修复[ab].txt";
      const independentFile = "修复a.txt";
      const driver = yield* GitVcsDriver.GitVcsDriver;
      const git = (cwd: string, args: string[]) =>
        driver
          .execute({ operation: "repair.test.stash", cwd, args })
          .pipe(Effect.map((r) => r.stdout.trimEnd()));
      yield* fs.makeDirectory(target);
      const init = ["-c", "init.defaultRefFormat=files", "init", "-b", "target"];
      if (backend === "reftable") {
        const help = yield* driver.execute({
          operation: "repair.test.stash",
          cwd: target,
          args: ["init", "-h"],
          allowNonZeroExit: true,
        });
        if (!(help.stdout + help.stderr).includes("--ref-format"))
          return ctx.skip("Git has no reftable support");
        init.push("--ref-format=reftable", "--object-format=sha256");
      }
      yield* git(target, init);
      yield* git(target, ["config", "user.name", "Test"]);
      yield* git(target, ["config", "user.email", "test@example.com"]);
      yield* fs.writeFileString(`${target}/notes`, "base\n");
      yield* fs.writeFileString(`${target}/${restoredFile}`, "original\n");
      yield* git(target, ["add", "."]);
      yield* git(target, ["commit", "-m", "base"]);
      yield* fs.writeFileString(`${target}/notes`, "integrated\n");
      yield* git(target, ["stash", "push"]);
      if (backend === "files") {
        yield* fs.writeFileString(`${target}/notes`, "integrated\n");
        yield* git(target, ["commit", "-am", "integrate stashed edit"]);
      } else {
        yield* git(target, ["commit", "--allow-empty", "-m", "advance after stash"]);
      }
      const base = yield* git(target, ["rev-parse", "HEAD"]);
      yield* git(target, ["stash", "pop"]);
      assert.equal(
        yield* git(target, ["status", "--porcelain"]),
        backend === "files" ? "" : " M notes",
      );
      assert.isNotEmpty(yield* git(target, ["rev-parse", "--verify", "AUTO_MERGE^{tree}"]));
      yield* git(target, ["worktree", "add", "-b", "fix", source, base]);
      yield* fs.writeFileString(`${source}/${restoredFile}`, "repaired\n");
      yield* git(source, ["stash", "push"]);
      yield* git(source, ["stash", "pop"]);
      assert.equal(yield* git(source, ["status", "--porcelain", "-z"]), ` M ${restoredFile}\0`);
      assert.isNotEmpty(yield* git(source, ["rev-parse", "--verify", "AUTO_MERGE^{tree}"]));
      assert.equal(yield* git(source, ["stash", "list"]), "");
      yield* fs.writeFileString(`${source}/${independentFile}`, "another part of the repair\n");
      yield* git(source, ["--literal-pathspecs", "add", "--", independentFile]);
      let stagedNote = backend === "files" ? "integrated" : "base";
      if (backend === "files") {
        assert.equal(
          yield* git(target, ["rev-parse", "AUTO_MERGE^{tree}"]),
          yield* git(target, ["rev-parse", "HEAD^{tree}"]),
        );
        const orig = yield* driver.execute({
          operation: "repair.test.stash",
          cwd: target,
          args: ["rev-parse", "--verify", "-q", "ORIG_HEAD"],
          allowNonZeroExit: true,
        });
        assert.notEqual(orig.stdout.trim(), base);
        stagedNote = "independent staged edit";
        yield* fs.writeFileString(`${target}/notes`, `${stagedNote}\n`);
        yield* git(target, ["add", "notes"]);
      } else {
        yield* fs.writeFileString(`${target}/user-added`, "unrelated staged edit\n");
        yield* git(target, ["add", "user-added"]);
      }
      const workflow = makeRepairWorkspace(driver, fs);
      yield* git(source, ["--literal-pathspecs", "add", "--", restoredFile]);
      const overlap = yield* Effect.flip(
        workflow.prepareWorkspaceRepair(target, source, "fix", base, "repair"),
      );
      assert.include(overlap.detail, "提交、搁置或取消暂存");
      yield* git(source, ["--literal-pathspecs", "restore", "--staged", "--", restoredFile]);
      for (const command of ["diff-tree", "diff-index"]) {
        const bounded = makeRepairWorkspace(
          {
            ...driver,
            execute: (input) =>
              driver.execute(
                input.args[0] === command && input.args.includes("--name-only")
                  ? { ...input, maxOutputBytes: 3 }
                  : input,
              ),
          },
          fs,
        );
        const unreadable = yield* Effect.flip(
          bounded.prepareWorkspaceRepair(target, source, "fix", base, "repair"),
        );
        assert.include(unreadable.detail, "文件列表不完整");
      }
      const repair = yield* workflow.prepareWorkspaceRepair(target, source, "fix", base, "repair");
      if (!repair) return assert.fail("expected the restored repair");
      yield* fs.writeFileString(`${target}/notes`, "local working copy\n");
      const result = yield* workflow.syncWorkspaceRepair(
        target,
        { status: "pending", base, repair, branch: "target" },
        "publish repair",
        true,
        base,
      );
      assert.equal(result.status, "committed");
      assert.equal(yield* git(target, ["rev-parse", "HEAD^"]), base);
      assert.deepEqual(
        (yield* git(target, ["diff", "-z", "--name-only", base, "HEAD"]))
          .split("\0")
          .filter(Boolean)
          .sort(),
        [restoredFile, independentFile].sort(),
      );
      if (backend === "reftable")
        assert.equal(yield* git(target, ["show", ":user-added"]), "unrelated staged edit");
      assert.equal(yield* git(target, ["show", ":notes"]), stagedNote);
      assert.equal(yield* fs.readFileString(`${target}/notes`), "local working copy\n");
      assert.equal(yield* fs.readFileString(`${target}/${restoredFile}`), "repaired\n");
      yield* fs.writeFileString(`${source}/${restoredFile}`, "stashed version\n");
      yield* git(source, ["stash", "push"]);
      yield* fs.writeFileString(`${source}/${restoredFile}`, "committed version\n");
      yield* git(source, ["commit", "-am", "conflicting change"]);
      const conflict = yield* driver.execute({
        operation: "repair.test.stash",
        cwd: source,
        args: ["stash", "pop"],
        allowNonZeroExit: true,
      });
      assert.equal(conflict.exitCode, 1);
      const entries = yield* git(source, ["ls-files", "--unmerged"]);
      assert.isNotEmpty(entries);
      const rejected = yield* Effect.flip(
        workflow.prepareWorkspaceRepair(target, source, "fix", base, "repair"),
      );
      assert.include(rejected.detail, "未完成的 Git 操作");
      assert.equal(yield* git(source, ["ls-files", "--unmerged"]), entries);
    }).pipe(Effect.scoped, Effect.provide(layer)),
);
