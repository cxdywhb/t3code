import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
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
      const run: ProcessRunner.ProcessRunner["Service"]["run"] = ({ args, onSpawn }) =>
        Effect.gen(function* () {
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
          if (operation === "feedback log-export") stdout = '{"result":{"taskId":99}}';
          if (operation.startsWith("exports "))
            expect(args.slice(args.indexOf("--task-id"), args.indexOf("--task-id") + 2)).toEqual([
              "--task-id",
              "99",
            ]);
          if (operation === "exports download") {
            const dest = path.join(args.at(-1)!, "fixture.log");
            yield* fs.writeFileString(dest, "incident").pipe(Effect.orDie);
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
        bindings: '{"scope":{"profile":"host-profile","region":"cn"}}',
        command: "fixture",
        run,
      };
      expect((yield* Effect.result(acquireIotFeedbackLog(input)))._tag).toBe("Failure");

      expect((yield* Effect.result(acquireIotFeedbackLog(input)))._tag).toBe("Failure");
      const downloaded = yield* acquireIotFeedbackLog(input);
      expect(yield* fs.readFileString(downloaded)).toBe("incident");
      expect(yield* acquireIotFeedbackLog(input)).toBe(downloaded);
      const inputsDirectory = yield* fs.makeTempDirectoryScoped();
      const copy = yield* acquireIotFeedbackLog({ ...input, inputsDirectory });
      yield* fs.remove(downloaded);
      expect(yield* fs.readFileString(copy)).toBe("incident");
      expect(
        (yield* Effect.result(acquireIotFeedbackLog({ ...input, bindingKey: "another-scope" })))
          ._tag,
      ).toBe("Failure");
      expect(calls).toEqual([
        "auth verify",
        "feedback log-export",
        "auth verify",
        "feedback log-export",
        ...Array<string>(7).fill("exports wait"),
        "exports download",
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
