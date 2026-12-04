import type { RuntimeRequestId, ThreadId } from "@t3tools/contracts";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { OrchestratorV2Error } from "./Orchestrator.ts";

const make = Effect.fn("UserInputAdmission.make")(function* () {
  const locks = yield* KeyedLock.make<ThreadId>();
  type BeforeAnswer = (
    id: RuntimeRequestId,
  ) => Effect.Effect<void | Effect.Effect<void>, OrchestratorV2Error>;
  const observers = new Map<ThreadId, Set<BeforeAnswer>>();
  const register = Effect.fn(function* (threadId: ThreadId, beforeAnswer: BeforeAnswer) {
    const closed = yield* Deferred.make<void>();
    const admit: BeforeAnswer = (id) =>
      Effect.raceFirst(
        beforeAnswer(id),
        Deferred.await(closed).pipe(Effect.andThen(Effect.interrupt)),
      );
    return yield* Effect.acquireRelease(
      Effect.sync(() => {
        const entries = observers.get(threadId) ?? new Set<BeforeAnswer>();
        entries.add(admit);
        observers.set(threadId, entries);
      }),
      () =>
        Effect.sync(() => {
          const entries = observers.get(threadId);
          entries?.delete(admit);
          if (!entries?.size) observers.delete(threadId);
        }).pipe(Effect.andThen(Deferred.succeed(closed, undefined))),
    );
  });
  return {
    register,
    withLock: locks.withLock,
    dispatch: <A, E, R>(
      threadId: ThreadId,
      id: RuntimeRequestId,
      dispatch: Effect.Effect<A, E, R>,
    ) =>
      locks.withLock(
        threadId,
        Effect.suspend(() => {
          const rollback: Array<Effect.Effect<void>> = [];
          return Effect.forEach(
            observers.get(threadId) ?? [],
            (admit) =>
              admit(id).pipe(
                Effect.map((release) => {
                  if (release) rollback.push(release);
                }),
              ),
            { discard: true },
          ).pipe(
            Effect.andThen(dispatch),
            Effect.onError(() => Effect.all(rollback, { discard: true })),
          );
        }),
      ),
  };
});
export class UserInputAdmission extends Context.Service<
  UserInputAdmission,
  Effect.Success<ReturnType<typeof make>>
>()("t3/orchestration-v2/UserInputAdmission") {}
export const layer = Layer.effect(UserInputAdmission, make());
