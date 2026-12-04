import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type * as ProcessRunner from "../processRunner.ts";
import { acquireIotFeedbackLog } from "./IotFeedbackLog.ts";

it.effect(
  "resumes the reserved export by task ID across attempts and reuses only the matching product log",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const stateDir = yield* fs.makeTempDirectoryScoped();
      const calls: string[] = [];
      let ready = false;
      const run: ProcessRunner.ProcessRunner["Service"]["run"] = ({ args }) =>
        Effect.gen(function* () {
          const operation = args.slice(0, 2).join(" ");
          calls.push(operation);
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
            stdout = JSON.stringify({ path: dest });
          }
          return {
            stdout,
            stderr: "",
            code: ChildProcessSpawner.ExitCode(operation === "exports wait" && !ready ? 1 : 0),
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
      ready = true;
      const downloaded = yield* acquireIotFeedbackLog(input);
      expect(yield* fs.readFileString(downloaded)).toBe("incident");
      expect(yield* acquireIotFeedbackLog(input)).toBe(downloaded);
      expect(
        (yield* Effect.result(acquireIotFeedbackLog({ ...input, bindingKey: "another-scope" })))
          ._tag,
      ).toBe("Failure");
      expect(calls).toEqual([
        "auth verify",
        "feedback log-export",
        "exports wait",
        "exports wait",
        "exports download",
      ]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
