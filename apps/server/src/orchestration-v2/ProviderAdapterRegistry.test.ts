import { assert, it } from "@effect/vitest";
import {
  type ModelSelection,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ThreadId,
  ProviderSetupError,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import type { ProviderAuthController } from "../provider/ProviderAuthService.ts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as ModelManifest from "../provider/ModelManifest.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

const driver = ProviderDriverKind.make("codex");
const personalId = ProviderInstanceId.make("codex_personal");
const workId = ProviderInstanceId.make("codex_work");

const makeAdapter = (instanceId: ProviderInstanceId): ProviderAdapter.ProviderAdapter["Service"] =>
  ({
    instanceId,
    driver,
    getCapabilities: () => Effect.die("capabilities are not used by this registry test"),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
    openSession: () => Effect.die("sessions are not used by this registry test"),
  }) as ProviderAdapter.ProviderAdapter["Service"];

const makeInstance = (
  instanceId: ProviderInstanceId,
  orchestrationAdapter: ProviderAdapter.ProviderAdapter["Service"],
  version: string | null = null,
  refreshedVersion = version,
): ProviderInstance => ({
  instanceId,
  driverKind: driver,
  continuationIdentity: {
    driverKind: driver,
    continuationKey: `codex:test:${instanceId}`,
  },
  displayName: String(instanceId),
  enabled: true,
  snapshot: {
    getSnapshot: Effect.succeed({ version, models: [] }),
    refresh: Effect.succeed({ version: refreshedVersion, models: [] }),
  } as unknown as ProviderInstance["snapshot"],
  orchestrationAdapter,
  textGeneration: {} as ProviderInstance["textGeneration"],
});

const personalAdapter = makeAdapter(personalId);
const workAdapter = makeAdapter(workId);
const instances = [
  makeInstance(personalId, personalAdapter),
  makeInstance(workId, workAdapter),
] as const;
const layerRegistry = ProviderAdapterRegistry.layerFromProviderInstanceRegistry.pipe(
  Layer.provide(ModelManifest.layerTest),
);

const providerInstanceRegistryLayer = (
  list: ReadonlyArray<ProviderInstance>,
): Layer.Layer<ProviderInstanceRegistry.ProviderInstanceRegistry> =>
  Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
    getInstance: (id) => Effect.succeed(list.find((instance) => instance.instanceId === id)),
    listInstances: Effect.succeed(list),
    listUnavailable: Effect.succeed([]),
    streamChanges: Stream.empty,
    subscribeChanges: Effect.never,
  });

const openOn = Effect.fn("openOn")(function* (instance: ProviderInstance) {
  const registry = yield* Effect.service(ProviderAdapterRegistry.ProviderAdapterRegistryV2).pipe(
    Effect.provide(layerRegistry.pipe(Layer.provide(providerInstanceRegistryLayer([instance])))),
  );
  return yield* (yield* registry.get(instance.instanceId))
    .openSession({
      threadId: ThreadId.make("gated-thread"),
      providerSessionId: ProviderSessionId.make("gated-session"),
      modelSelection: { instanceId: instance.instanceId, model: "test-model" },
      runtimePolicy: { runtimeMode: "full-access", interactionMode: "default", cwd: "/workspace" },
    })
    .pipe(Effect.exit);
});

it.effect("uses advertised effort on the first turn and preserves a saved choice", () =>
  Effect.gen(function* () {
    const openedWith: ModelSelection[] = [];
    const sent: ModelSelection[] = [];
    const adapter = {
      ...personalAdapter,
      openSession: (input) =>
        Effect.sync(() => {
          openedWith.push(input.modelSelection);
          return {
            startTurn: (turn: ProviderAdapter.ProviderAdapterTurnInput) =>
              Effect.sync(() => {
                sent.push(turn.modelSelection);
                return {} as never;
              }),
          } as unknown as ProviderAdapter.ProviderAdapterSessionRuntime;
        }),
    } satisfies ProviderAdapter.ProviderAdapter["Service"];
    const instance = makeInstance(personalId, adapter);
    const capability = (levels: ReadonlyArray<string>) => ({
      optionDescriptors: [
        {
          id: "reasoningEffort",
          label: "Reasoning",
          type: "select" as const,
          currentValue: "low",
          options: levels.map((id) => ({ id, label: id })),
        },
      ],
    });
    const result = yield* openOn({
      ...instance,
      snapshot: {
        ...instance.snapshot,
        getSnapshot: instance.snapshot.getSnapshot.pipe(
          Effect.map((snapshot) => ({
            ...snapshot,
            models: [
              {
                slug: "test-model",
                name: "Test model",
                isCustom: false,
                capabilities: capability(["low", "medium", "high"]),
              },
              {
                slug: "second-model",
                name: "Second model",
                isCustom: false,
                capabilities: capability(["low", "high"]),
              },
            ],
          })),
        ),
      },
    });
    const runtime = yield* result;
    const original = { instanceId: personalId, model: "test-model" };
    const medium = { ...original, options: [{ id: "reasoningEffort", value: "medium" }] };
    const low = { ...original, options: [{ id: "reasoningEffort", value: "low" }] };
    const second = { instanceId: personalId, model: "second-model" };
    for (const modelSelection of [original, low, second]) {
      yield* runtime.startTurn({
        modelSelection,
        runtimePolicy: { cwd: "/workspace" },
      } as ProviderAdapter.ProviderAdapterTurnInput);
    }
    assert.deepEqual(openedWith, [medium]);
    assert.deepEqual(sent, [medium, low, second]);
  }),
);

it.effect("refuses a session only when a fresh probe still rates the version broken", () =>
  Effect.gen(function* () {
    const opened = { ...personalAdapter, openSession: () => Effect.succeed({} as never) };
    const refused = yield* openOn(makeInstance(personalId, opened, "0.100.0"));
    assert.include(JSON.stringify(refused), "0.100.0 does not work with this T3 Code release");
    // Updated since the last probe.
    assert.isTrue(
      Exit.isSuccess(yield* openOn(makeInstance(personalId, opened, "0.100.0", "0.200.0"))),
    );
    // An adapter that rates the handshake version is not judged on the probe.
    const handshake = { ...opened, checksVersionAtHandshake: true };
    assert.isTrue(Exit.isSuccess(yield* openOn(makeInstance(personalId, handshake, "0.100.0"))));
  }),
);

it.effect(
  "blocks a new session while another instance changes their shared provider credentials",
  () =>
    Effect.gen(function* () {
      const unused = () => Effect.die("unused auth operation");
      const auth: ProviderAuthController = {
        credentialBinding: { owner: "provider", key: "shared-cli" },
        isChangingCredentials: Effect.succeed(false),
        start: unused,
        complete: unused,
        cancel: unused,
        logout: unused,
        subscribe: () => Stream.empty,
      };
      const related = [
        { ...instances[0], auth },
        { ...instances[1], auth: { ...auth, isChangingCredentials: Effect.succeed(true) } },
      ];
      const registry = yield* Effect.service(
        ProviderAdapterRegistry.ProviderAdapterRegistryV2,
      ).pipe(
        Effect.provide(layerRegistry.pipe(Layer.provide(providerInstanceRegistryLayer(related)))),
      );
      const adapter = yield* registry.get(personalId);
      const error = yield* adapter
        .openSession({
          threadId: ThreadId.make("new-thread"),
          providerSessionId: ProviderSessionId.make("new-session"),
          modelSelection: { instanceId: personalId, model: "test-model" },
          runtimePolicy: {
            runtimeMode: "full-access",
            interactionMode: "default",
            cwd: "/workspace",
          },
        })
        .pipe(Effect.flip);
      assert.instanceOf(error, ProviderAdapter.ProviderAdapterOpenSessionError);
      assert.instanceOf(error.cause, ProviderSetupError);
    }),
);
