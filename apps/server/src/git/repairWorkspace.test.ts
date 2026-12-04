import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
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
  "ignored file",
  "untracked file",
  "ref lock",
  "sparse checkout",
] as const)("preserves the checkout when a %s races repair publication", (race) =>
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
    yield* git(source, ["init", "-b", "fixture"]);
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
    yield* git(source, ["add", "--force", file]);
    yield* git(source, ["commit", "-m", "repair"]);
    const repair = yield* git(source, ["rev-parse", "HEAD"]);
    yield* git(source, ["branch", "other", base]);
    yield* git(source, ["worktree", "add", "-b", "target", target, base]);
    if (race === "sparse checkout")
      yield* git(target, ["sparse-checkout", "set", "--no-cone", "/notes", "/.gitignore"]);
    yield* git(target, ["update-index", "--split-index"]);
    yield* fs.writeFileString(`${target}/notes`, "staged notes\n");
    yield* git(target, ["add", "notes"]);
    yield* fs.writeFileString(`${target}/notes`, "unstaged notes\n");

    const hooks = `${dir}/hooks`;
    yield* fs.makeDirectory(hooks);
    yield* git(source, ["config", "core.hooksPath", hooks]);
    yield* fs.writeFileString(
      `${hooks}/post-merge`,
      "#!/bin/sh\nprintf '%s' \"$1\" > merge-hook-argument\nexit 1\n",
    );
    yield* fs.chmod(`${hooks}/post-merge`, 0o755);
    const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
    let interleaved = false;
    const guarded = yield* makeGitVcsDriverCore().pipe(
      Effect.provideService(
        ChildProcessSpawner.ChildProcessSpawner,
        ChildProcessSpawner.make((command) =>
          Effect.gen(function* () {
            if (
              !interleaved &&
              ChildProcess.isStandardCommand(command) &&
              (race === "earlier switch"
                ? command.args[0] === "commit-tree"
                : command.args.includes("merge") || command.args.includes("read-tree"))
            ) {
              interleaved = true;
              if (race === "branch switch" || race === "earlier switch") {
                yield* external
                  .execute({
                    operation: "repair.test.switch",
                    cwd: target,
                    args: ["switch", "other"],
                    allowNonZeroExit: true,
                  })
                  .pipe(Effect.orDie);
              } else if (race === "ref lock") {
                yield* fs
                  .writeFileString(`${source}/.git/refs/heads/target.lock`, "")
                  .pipe(Effect.orDie);
              } else if (race !== "sparse checkout") {
                yield* fs
                  .writeFileString(`${target}/${file}`, "local contents\n")
                  .pipe(Effect.orDie);
              }
            }
            return yield* delegate.spawn(command);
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
      race === "earlier switch" ? "other" : "target",
    );
    assert.equal(yield* git(target, ["show", ":notes"]), "staged notes");
    assert.equal(yield* fs.readFileString(`${target}/notes`), "unstaged notes\n");
    assert.isNotEmpty(yield* git(target, ["rev-parse", "--shared-index-path"]));
    if (race === "branch switch" || race === "sparse checkout") {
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
      if (race === "earlier switch" || race === "ref lock") {
        assert.isFalse(yield* fs.exists(`${target}/${file}`));
      } else {
        assert.isDefined(result.waitingOn);
        assert.equal(yield* fs.readFileString(`${target}/${file}`), "local contents\n");
      }
    }
  }).pipe(Effect.scoped, Effect.provide(layer)),
);
