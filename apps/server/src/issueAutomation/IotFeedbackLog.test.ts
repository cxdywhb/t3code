import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Semaphore from "effect/Semaphore";
import * as TestClock from "effect/testing/TestClock";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ProcessRunner from "../processRunner.ts";
import { acquireIotFeedbackLog } from "./IotFeedbackLog.ts";

it.effect(
  "resumes the reserved export by task ID across attempts and reuses only the matching product log",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const stateDir = yield* fs.makeTempDirectoryScoped();
      const calls: string[] = [];
      let spawnFailure = true;
      let waits = 0;
      let loseDownloadResponse = true;
      let model = "product-b";
      let region = "cn";
      const run: ProcessRunner.ProcessRunner["Service"]["run"] = ({
        args: rawArgs,
        command,
        onSpawn,
      }) =>
        Effect.gen(function* () {
          const args = command === "python3" ? rawArgs.slice(4) : rawArgs;
          const operation = args.slice(0, 2).join(" ");
          calls.push(operation);
          if (operation === "feedback log-export" && spawnFailure) {
            spawnFailure = false;
            return yield* new ProcessRunner.ProcessSpawnError({
              command: "fixture",
              argumentCount: args.length,
              cause: "not started",
            });
          }
          onSpawn?.();
          if (operation === "exports wait") waits++;
          let stdout = "{}";
          if (operation === "feedback list") {
            expect(args).toContain("product-a");
            stdout = JSON.stringify({ result: { list: [{ id: 42, model, region }], total: 1 } });
          }
          if (operation === "feedback log-export") stdout = '{"result":{"taskId":99}}';
          if (operation.startsWith("exports "))
            expect(args.slice(args.indexOf("--task-id"), args.indexOf("--task-id") + 2)).toEqual([
              "--task-id",
              "99",
            ]);
          if (operation === "exports download") {
            const dest = path.join(args.at(-1)!, "fixture.log");
            yield* fs.writeFileString(dest, "incident").pipe(Effect.orDie);
            if (loseDownloadResponse) {
              loseDownloadResponse = false;
              return yield* new ProcessRunner.ProcessReadError({
                command: "fixture",
                argumentCount: args.length,
                stream: "stdout",
                cause: "lost receipt",
              });
            }
            stdout = JSON.stringify({ path: yield* fs.realPath(dest).pipe(Effect.orDie) });
          }
          return {
            stdout,
            stderr: waits === 1 ? "暂时无法查询" : "等待导出任务超时",
            code: ChildProcessSpawner.ExitCode(operation === "exports wait" && waits < 7 ? 1 : 0),
            timedOut: false,
            stdoutTruncated: false,
            stderrTruncated: false,
            stdoutInvalidUtf8: false,
            stderrInvalidUtf8: false,
          };
        });
      const input = {
        stateDir,
        bindingKey: "scope",
        issueKey: "5",
        feedbackId: "42",
        bindings: '{"scope":{"profile":"host-profile","region":"cn","model":"product-a"}}',
        maxBytes: 256 * 1024 * 1024,
        workers: yield* Semaphore.make(2),
        inputsDirectory: yield* fs.makeTempDirectoryScoped(),
        command: "fixture",
        run,
      };
      const acquire = (overrides: Partial<typeof input> = {}) =>
        acquireIotFeedbackLog({ ...input, ...overrides });
      expect((yield* Effect.result(acquire()))._tag).toBe("Failure");
      model = "product-a";
      region = "de";
      expect((yield* Effect.result(acquire()))._tag).toBe("Failure");
      expect(calls).toEqual(["feedback list", "feedback list"]);
      region = "cn";
      expect((yield* Effect.result(acquire()))._tag).toBe("Failure");
      expect((yield* Effect.result(acquire()))._tag).toBe("Failure");
      expect((yield* Effect.result(acquire()))._tag).toBe("Failure");
      const downloaded = yield* acquire();
      expect(downloaded.size).toBe(8);
      expect(yield* fs.readFileString(downloaded.path)).toBe("incident");
      const inputsDirectory = yield* fs.makeTempDirectoryScoped();
      const copy = yield* acquire({ inputsDirectory });
      yield* fs.writeFileString(copy.path, "changed");
      expect(yield* fs.readFileString(downloaded.path)).toBe("incident");
      expect(
        yield* Effect.result(
          acquire({ inputsDirectory: yield* fs.makeTempDirectoryScoped(), maxBytes: 7 }),
        ),
      ).toMatchObject({ _tag: "Failure" });
      const fresh = yield* acquire({ inputsDirectory: yield* fs.makeTempDirectoryScoped() });
      expect(yield* fs.readFileString(fresh.path)).toBe("incident");
      expect((yield* Effect.result(acquire({ bindingKey: "another-scope" })))._tag).toBe("Failure");
      const cacheRoot = path.join(stateDir, "issue-automation-assets", "feedback");
      const [key] = yield* fs.readDirectory(cacheRoot);
      const cache = path.join(cacheRoot, key!);
      const journal = path.join(cache, "export.json");
      const receipt = JSON.parse(yield* fs.readFileString(journal));
      const legacy = path.join(cache, "legacy.log");
      yield* fs.rename(path.join(cache, receipt.downloadDirectory, receipt.file), legacy);
      yield* fs.writeFileString(
        journal,
        JSON.stringify({ taskId: "99", file: "legacy.log", verifiedModel: "product-a" }),
      );
      const oldTask = path.join(inputsDirectory, "old-hardlink.log");
      yield* fs.link(legacy, oldTask);
      yield* acquire({ inputsDirectory: yield* fs.makeTempDirectoryScoped() });
      yield* fs.writeFileString(oldTask, "tampered");
      const isolated = yield* acquire({ inputsDirectory: yield* fs.makeTempDirectoryScoped() });
      expect(yield* fs.readFileString(isolated.path)).toBe("incident");
      expect(calls.filter((op) => op === "feedback log-export")).toHaveLength(2);
      expect(calls.filter((op) => op === "exports download")).toHaveLength(1);
      expect(calls.filter((op) => op === "exports wait")).toHaveLength(7);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "bounds queued and running exports and releases their receipts and worker slots at the deadline",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const entered = yield* Deferred.make<void>();
      const workers = yield* Semaphore.make(1);
      const stateDir = yield* fs.makeTempDirectoryScoped();
      const inputsDirectory = yield* fs.makeTempDirectoryScoped();
      let submissions = 0;
      let waiting = true;
      const run: ProcessRunner.ProcessRunner["Service"]["run"] = ({
        args: raw,
        command,
        onSpawn,
      }) =>
        Effect.gen(function* () {
          const args = command === "python3" ? raw.slice(4) : raw;
          const op = args.slice(0, 2).join(" ");
          onSpawn?.();
          let result = {};
          if (op === "feedback log-export") {
            submissions++;
            result = { taskId: 10 };
          }
          if (op === "exports wait" && waiting) {
            yield* Deferred.succeed(entered, undefined);
            return yield* Effect.never;
          }
          if (op === "exports download") {
            const path = args.at(-1)! + "/log.txt";
            yield* fs.writeFileString(path, "test").pipe(Effect.orDie);
            result = { path };
          }
          return {
            stdout: JSON.stringify(result),
            stderr: "",
            code: ChildProcessSpawner.ExitCode(0),
            timedOut: false,
            stdoutTruncated: false,
            stderrTruncated: false,
            stdoutInvalidUtf8: false,
            stderrInvalidUtf8: false,
          };
        });
      const acquire = (id: string) =>
        acquireIotFeedbackLog({
          stateDir,
          inputsDirectory,
          workers,
          issueKey: "item",
          feedbackId: id,
          command: "fixture",
          run,
          bindingKey: "product-a",
          maxBytes: 256 * 1024 * 1024,
          bindings:
            '{"product-a":{"profile":"operator","region":"cn","confirmedFeedbackIds":["42","43"]}}',
        });
      const first = yield* acquire("42").pipe(Effect.result, Effect.forkScoped);
      yield* Deferred.await(entered);
      const second = yield* acquire("43").pipe(Effect.result, Effect.forkScoped);
      yield* TestClock.adjust("10 minutes");
      expect((yield* Fiber.join(first))._tag).toBe("Failure");
      expect((yield* Fiber.join(second))._tag).toBe("Failure");
      expect(submissions).toBe(1);
      waiting = false;
      expect((yield* acquire("42")).size).toBe(4);
      expect(submissions).toBe(1);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.live("enforces the remaining task bytes during the CLI write and drops partial output", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { run } = yield* ProcessRunner.ProcessRunner;
    const stateDir = yield* fs.makeTempDirectoryScoped();
    const inputsDirectory = yield* fs.makeTempDirectoryScoped();
    const command = path.join(stateDir, "fixture-cli");
    const countFile = path.join(stateDir, "bytes-written");
    const workers = yield* Semaphore.make(1);
    const accepts = (runCli: typeof run) =>
      acquireIotFeedbackLog({
        stateDir,
        inputsDirectory,
        workers,
        maxBytes: 1024,
        command,
        run: runCli,
        bindingKey: "product",
        bindings: '{"product":{"profile":"test","region":"cn","confirmedFeedbackIds":["42"]}}',
        feedbackId: "42",
        issueKey: "test",
      });
    const reserve = yield* accepts(() => Effect.die("must reserve before exporting")).pipe(
      Effect.provideService(HostProcess.Platform, "win32"),
      Effect.result,
    );
    expect(reserve).toMatchObject({ _tag: "Failure" });
    if ((yield* HostProcess.Platform) === "win32") return;
    yield* fs.writeFileString(
      command,
      [
        "#!/usr/bin/env python3",
        "import json, os, sys",
        "if sys.argv[1:3] == ['exports', 'download']:",
        "    dest = os.path.join(sys.argv[-1], '.fixture.part')",
        "    with open(dest, 'wb', buffering=0) as out:",
        "        out.write(b'x' * 2048)",
        `    with open(${JSON.stringify(countFile)}, 'w') as counter:`,
        "        counter.write(str(os.stat(dest).st_size))",
        "    sys.exit(1)",
        "print(json.dumps({'taskId':'42'}))",
      ].join("\n"),
    );
    yield* fs.chmod(command, 0o700);
    expect((yield* Effect.result(accepts(run)))._tag).toBe("Failure");
    expect(yield* fs.readFileString(countFile)).toBe("1024");
    const feedback = path.join(stateDir, "issue-automation-assets", "feedback");
    const [key] = yield* fs.readDirectory(feedback);
    const dir = path.join(feedback, key!);
    const receipt = JSON.parse(yield* fs.readFileString(path.join(dir, "export.json")));
    expect(yield* fs.readDirectory(path.join(dir, receipt.downloadDirectory))).toEqual([]);
  }).pipe(
    Effect.scoped,
    Effect.provide(ProcessRunner.layer.pipe(Layer.provideMerge(NodeServices.layer))),
  ),
);
