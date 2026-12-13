import {
  CommandId,
  EventId,
  MessageId,
  TurnItemId,
  type OrchestrationV2DomainEvent,
  type ThreadId,
} from "@t3tools/contracts";
import { bindingKey, digest, type Binding } from "@t3tools/muse-bridge/binding";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";

const messageId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256));
const bindingRecord = Schema.fromJsonString(
  Schema.Struct({
    profile: Schema.String,
    path: Schema.String,
    pending: Schema.Boolean,
    anchor: Schema.optional(messageId),
    historyStart: Schema.optional(messageId),
    localTurns: Schema.optional(Schema.Array(Schema.Struct({ after: messageId, end: messageId }))),
  }),
);
const text = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(48_100));
const batch = Schema.Struct({
  cursor: messageId,
  rounds: Schema.Array(Schema.Struct({ id: messageId, question: text, answer: text })).check(
    Schema.isMaxLength(8),
  ),
});

export class MuseHistorySync extends Context.Service<
  MuseHistorySync,
  {
    readonly sync: (input: {
      readonly threadId: ThreadId;
      readonly profile: string;
      readonly url: string;
      readonly read: (input: {
        path: string;
        cursor: string;
        localTurns: Readonly<NonNullable<Binding["localTurns"]>>;
      }) => Promise<unknown>;
    }) => Effect.Effect<void>;
  }
>()("t3/preview/MuseHistorySync") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const environmentId = yield* environment.getEnvironmentId;
  const projection = yield* ProjectionStore.ProjectionStoreV2;
  const events = yield* EventSink.EventSinkV2;
  const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
  const root = path.join(config.baseDir, "muse-bridge");

  const sync = Effect.fn("MuseHistorySync.sync")(
    function* ({
      threadId,
      profile,
      url,
      read,
    }: Parameters<MuseHistorySync["Service"]["sync"]>[0]) {
      const thread = yield* projection.getThread(threadId);
      if (thread.deletedAt !== null || thread.handoff?.state === "departed") return;

      const key = bindingKey(environmentId, thread.providerInstanceId, threadId);
      const file = path.join(root, key + ".json");
      const cursorFile = path.join(root, key + ".cursor");
      const raw = yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => ""));
      if (!raw) return;
      const binding = yield* Schema.decodeEffect(bindingRecord)(raw);
      if (
        binding.pending !== false ||
        binding.profile !== profile ||
        !/^\/thread\/[\w-]+$/.test(binding.path) ||
        binding.path === "/thread/new" ||
        url !== "https://muse.ai" + binding.path ||
        !binding.anchor
      )
        return;
      const saved = yield* fs.readFileString(cursorFile).pipe(Effect.orElseSucceed(() => ""));
      const cursor = saved || binding.historyStart || binding.anchor;
      const result = yield* Effect.tryPromise({
        try: () => read({ path: binding.path, cursor, localTurns: binding.localTurns ?? [] }),
        catch: () => "Muse page is unavailable" as const,
      }).pipe(Effect.timeout("2 seconds"));
      const decoded = Schema.decodeUnknownOption(batch)(result);
      if (Option.isNone(decoded) || decoded.value.cursor === cursor) return;

      yield* executor.withLock(
        threadId,
        Effect.gen(function* () {
          // An ACP send can change the boundary while the page is being read.
          if ((yield* fs.readFileString(file)) !== raw) return;
          const current = yield* fs.readFileString(cursorFile).pipe(Effect.orElseSucceed(() => ""));
          if (current !== saved) return;
          const latest = yield* projection.getThread(threadId);
          if (
            latest.providerInstanceId !== thread.providerInstanceId ||
            latest.deletedAt !== null ||
            latest.handoff?.state === "departed"
          )
            return;
          const now = yield* DateTime.now;
          let ordinal = yield* projection.getNextTurnItemOrdinal(threadId);
          for (const round of decoded.value.rounds) {
            const roundKey = digest(`${key}:${binding.path}:${round.id}`);
            const commandId = CommandId.make("muse-history:" + roundKey);
            const rows: OrchestrationV2DomainEvent[] = [];
            for (const [role, value] of [
              ["user", round.question],
              ["assistant", round.answer],
            ] as const) {
              const id = MessageId.make(`${commandId}:${role}`);
              const source = {
                createdBy: role === "user" ? ("user" as const) : ("agent" as const),
                creationSource: "provider" as const,
              };
              const common = { threadId, runId: null, nodeId: null, updatedAt: now };
              rows.push(
                {
                  type: "message.updated",
                  id: EventId.make(`${id}:message`),
                  occurredAt: now,
                  threadId,
                  payload: {
                    ...common,
                    ...source,
                    id,
                    role,
                    text: value,
                    attachments: [],
                    streaming: false,
                    createdAt: now,
                  },
                },
                {
                  type: "turn-item.updated",
                  id: EventId.make(`${id}:item`),
                  occurredAt: now,
                  threadId,
                  payload: {
                    ...common,
                    id: TurnItemId.make(id),
                    providerThreadId: null,
                    providerTurnId: null,
                    nativeItemRef: null,
                    parentItemId: null,
                    ordinal: ordinal++,
                    status: "completed",
                    title: null,
                    startedAt: now,
                    completedAt: now,
                    messageId: id,
                    text: value,
                    ...(role === "user"
                      ? {
                          type: "user_message",
                          ...source,
                          inputIntent: "turn_start",
                          attachments: [],
                        }
                      : { type: "assistant_message", streaming: false }),
                  },
                },
              );
            }
            yield* events.commitCommand({
              commandId,
              commandType: "muse.history.sync",
              threadId,
              acceptedAt: now,
              events: rows,
              effects: [],
            });
          }
          const temp = cursorFile + ".tmp";
          yield* fs.writeFileString(temp, decoded.value.cursor, { mode: 0o600 });
          yield* fs.rename(temp, cursorFile);
        }),
      );
    },
    (effect) => effect.pipe(Effect.ignore),
  );

  return MuseHistorySync.of({ sync });
});

export const layer = Layer.effect(MuseHistorySync, make);
