import { expect, it } from "@effect/vitest";
import { RuntimeRequestId, ThreadId } from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Semaphore from "effect/Semaphore";
import * as Admission from "./UserInputAdmission.ts";

it.effect("admits an answer before dispatch and leaves other threads free to answer", () =>
  Effect.gen(function* () {
    const admission = yield* Admission.UserInputAdmission;
    const waiting = yield* Deferred.make<void>();
    const admitted = yield* Deferred.make<void>();
    const slots = yield* Semaphore.make(0);
    const threadId = ThreadId.make("waiting");
    const question = RuntimeRequestId.make("question");
    yield* admission.register(threadId, () =>
      Deferred.succeed(waiting, undefined).pipe(Effect.andThen(slots.take(1)), Effect.asVoid),
    );
    const reply = yield* admission
      .dispatch(threadId, question, Deferred.succeed(admitted, undefined))
      .pipe(Effect.forkChild);
    yield* Deferred.await(waiting);
    yield* admission.dispatch(ThreadId.make("other"), question, Effect.void);
    expect(yield* Deferred.isDone(admitted)).toBe(false);
    yield* slots.release(1);
    yield* Fiber.join(reply);
    expect(yield* Deferred.isDone(admitted)).toBe(true);
  }).pipe(Effect.provide(Admission.layer)),
);

it.effect("returns capacity if dispatch rejects the answer", () =>
  Effect.gen(function* () {
    const admission = yield* Admission.UserInputAdmission;
    const slots = yield* Semaphore.make(1);
    const thread = ThreadId.make("waiting");
    const question = RuntimeRequestId.make("question");
    yield* admission.register(thread, () =>
      slots.take(1).pipe(Effect.as(slots.release(1).pipe(Effect.asVoid))),
    );
    const outcome = yield* Effect.result(
      admission.dispatch(thread, question, Effect.fail("invalid answer")),
    );
    expect(outcome._tag).toBe("Failure");
    expect(yield* slots.take(1)).toBe(1);
  }).pipe(Effect.provide(Admission.layer)),
);
