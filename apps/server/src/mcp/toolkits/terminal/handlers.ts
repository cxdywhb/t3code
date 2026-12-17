import { GLOBAL_TERMINAL_THREAD_ID, OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as TerminalManager from "../../../terminal/Manager.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { TerminalToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(TerminalToolkit, {
  global_terminal_list: McpToolAccess.readsAsCaller(() =>
    Effect.flatMap(TerminalManager.TerminalManager, (manager) => manager.listGlobal),
  ),
  global_terminal_open: McpToolAccess.writesEnvironment((input, check) =>
    Effect.gen(function* () {
      const manager = yield* TerminalManager.TerminalManager;
      yield* check;
      return yield* manager
        .openGlobal(input)
        .pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({ code: "invalid_request", message: error.message }),
          ),
        );
    }),
  ),
  global_terminal_read: McpToolAccess.readsAsCaller((input) =>
    Effect.flatMap(TerminalManager.TerminalManager, (manager) => manager.readGlobal(input)).pipe(
      Effect.mapError(
        (error) => new OrchestratorMcpFailure({ code: "invalid_request", message: error.message }),
      ),
    ),
  ),
  global_terminal_write: McpToolAccess.writesEnvironment(({ terminalId, pid, data }, check) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      yield* McpInvocationContext.requireThreadScope(scope, "Writing to a shared terminal");
      const manager = yield* TerminalManager.TerminalManager;
      // A paste can hold the PTY while the caller loses full access.
      const context = yield* Effect.context<Effect.Services<typeof check>>();
      let checkFailure: OrchestratorMcpFailure | undefined;
      const canWrite = check.pipe(
        Effect.provide(context),
        Effect.match({
          onFailure: (error) => {
            checkFailure = error;
            return false;
          },
          onSuccess: () => true,
        }),
      );
      const sent = yield* manager
        .writeAuthorized(
          { threadId: GLOBAL_TERMINAL_THREAD_ID, terminalId, expectedPid: pid, data },
          canWrite,
        )
        .pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({
                code: "invalid_request",
                message:
                  error._tag === "TerminalProcessChangedError"
                    ? "The shared tab closed or its shell changed. Read the tab again before sending input."
                    : error.message,
              }),
          ),
        );
      if (!sent) {
        if (checkFailure !== undefined) return yield* checkFailure;
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message:
            "Input was not sent because earlier input was interrupted. Read the tab again before retrying.",
        });
      }
      return { sent };
    }),
  ),
});
