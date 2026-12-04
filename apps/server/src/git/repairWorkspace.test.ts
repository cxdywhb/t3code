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
  "open merge",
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
    if (race === "reftable and SHA-256" || race === "reftable cherry-pick") {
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
    if (race === "open merge") {
      yield* git(source, ["switch", "-c", "in-progress", base]);
      yield* fs.writeFileString(`${source}/merged-file`, "other merge\n");
      yield* git(source, ["add", "merged-file"]);
      yield* git(source, ["commit", "-m", "external change"]);
    }
    yield* git(source, ["worktree", "add", "-b", "target", target, base]);
    if (race === "sparse checkout")
      yield* git(target, ["sparse-checkout", "set", "--no-cone", "/notes", "/.gitignore"]);
    yield* git(target, ["update-index", "--split-index"]);
    const editNotes = Effect.gen(function* () {
      yield* fs.writeFileString(`${target}/notes`, "staged notes\n");
      yield* git(target, ["add", "notes"]);
      yield* fs.writeFileString(`${target}/notes`, "unstaged notes\n");
    });
    if (race !== "open merge") yield* editNotes;

    const hooks = `${dir}/hooks`;
    yield* fs.makeDirectory(hooks);
    yield* git(source, ["config", "core.hooksPath", hooks]);
    yield* fs.writeFileString(
      `${hooks}/post-merge`,
      "#!/bin/sh\nprintf '%s' \"$1\" > merge-hook-argument\nexit 1\n",
    );
    yield* fs.chmod(`${hooks}/post-merge`, 0o755);
    const scope = yield* Effect.scope;
    const switchGate = `${hooks}/continue-switch`;
    const releaseSwitch = fs.writeFileString(switchGate, "").pipe(Effect.orDie);
    let finishSwitch: Effect.Effect<void> | undefined;
    if (race === "prepared switch") {
      yield* fs.writeFileString(
        `${hooks}/reference-transaction`,
        [
          "#!/usr/bin/env node",
          "if (process.argv[2] === 'prepared' && process.env.T3_TEST_SWITCH_GATE) {",
          "  const fs = require('node:fs');",
          "  const gate = process.env.T3_TEST_SWITCH_GATE;",
          "  const watcher = fs.watch(__dirname, () => { if (fs.existsSync(gate)) watcher.close(); });",
          "  if (fs.existsSync(gate)) watcher.close();",
          "  else process.stderr.write('switch prepared\\n');",
          "  setTimeout(() => process.exit(1), 5000).unref();",
          "}",
        ].join("\n"),
      );
      yield* fs.chmod(`${hooks}/reference-transaction`, 0o755);
      yield* Effect.addFinalizer(() => releaseSwitch);
    }
    const pauseSwitch = Effect.gen(function* () {
      const prepared = yield* Deferred.make<void>();
      const child = yield* external
        .execute({
          operation: "repair.test.preparedSwitch",
          cwd: target,
          args: ["switch", "other"],
          env: { T3_TEST_SWITCH_GATE: switchGate },
          timeoutMs: 5_000,
          progress: {
            onStderrLine: (line) =>
              line === "switch prepared"
                ? Effect.asVoid(Deferred.succeed(prepared, undefined))
                : Effect.void,
          },
        })
        .pipe(Effect.forkIn(scope));
      yield* Effect.raceFirst(
        Deferred.await(prepared),
        Fiber.join(child).pipe(Effect.andThen(Effect.die("git switch never paused"))),
      );
      const admin = yield* git(target, ["rev-parse", "--absolute-git-dir"]);
      assert.isFalse(yield* fs.exists(`${admin}/index.lock`));
      assert.isTrue(yield* fs.exists(`${admin}/HEAD.lock`));
      assert.equal(yield* git(target, ["symbolic-ref", "--short", "HEAD"]), "target");
      return releaseSwitch.pipe(Effect.andThen(Fiber.join(child)), Effect.asVoid, Effect.orDie);
    });
    const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
    let interleaved = false;
    const guarded = yield* makeGitVcsDriverCore().pipe(
      Effect.provideService(
        ChildProcessSpawner.ChildProcessSpawner,
        ChildProcessSpawner.make((command) =>
          Effect.gen(function* () {
            if (
              finishSwitch &&
              ChildProcess.isStandardCommand(command) &&
              command.args.includes("update-ref") &&
              command.args.includes("--stdin")
            ) {
              yield* finishSwitch;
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
              race === "reftable cherry-pick" ||
              race === "ref lock" ||
              race === "ref contention and edits"
                ? command.args[0] === "commit-tree"
                : command.args.includes("merge") || command.args.includes("read-tree"))
            ) {
              interleaved = true;
              if (race === "prepared switch") {
                finishSwitch = yield* pauseSwitch.pipe(Effect.orDie);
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
    const result = yield* makeRepairWorkspace(guarded, fs).syncWorkspaceRepair(
      target,
      { status: "pending", base, repair, branch: "target" },
      "publish repair",
      true,
    );

    assert.isTrue(interleaved);
    assert.equal(yield* git(target, ["rev-parse", "other"]), base);
    assert.equal(
      yield* git(target, ["symbolic-ref", "--short", "HEAD"]),
      race === "earlier switch" || race === "prepared switch" ? "other" : "target",
    );
    assert.equal(yield* git(target, ["show", ":notes"]), "staged notes");
    assert.equal(yield* fs.readFileString(`${target}/notes`), "unstaged notes\n");
    assert.isNotEmpty(yield* git(target, ["rev-parse", "--shared-index-path"]));
    if (
      race === "branch switch" ||
      race === "sparse checkout" ||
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
      } else if (race === "earlier switch" || race === "ref lock") {
        assert.isFalse(yield* fs.exists(`${target}/${file}`));
      } else {
        assert.isDefined(result.waitingOn);
        assert.equal(yield* fs.readFileString(`${target}/${file}`), "local contents\n");
      }
    }
  }).pipe(Effect.scoped, Effect.provide(layer)),
);
