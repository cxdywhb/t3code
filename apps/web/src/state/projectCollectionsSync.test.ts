import {
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  type AuthEnvironmentScope,
  type AuthSessionState,
  type ClientSettings,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import {
  createProjectCollectionState,
  deleteProjectCollectionState,
  moveProjectInCollectionState,
} from "@t3tools/client-runtime/state/project-collections";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

interface MockEnvState {
  phase: "connected" | "disconnected";
  generation: number;
  settings: ServerSettings | null;
  scopes: ReadonlyArray<AuthEnvironmentScope>;
  legacyServer?: boolean;
}

const { registryState, clientSettingsState, serverCommands, serverUpdateCalls } = vi.hoisted(
  () => ({
    registryState: {
      registry: null as AtomRegistry.AtomRegistry | null,
      catalogAtom: null as Atom.Writable<
        { readonly entries: ReadonlyMap<EnvironmentId, { readonly environmentId: EnvironmentId }> },
        { readonly entries: ReadonlyMap<EnvironmentId, { readonly environmentId: EnvironmentId }> }
      > | null,
      connectionAtoms: new Map<
        EnvironmentId,
        Atom.Writable<
          AsyncResult.AsyncResult<{ readonly phase: string; readonly generation: number }>,
          AsyncResult.AsyncResult<{ readonly phase: string; readonly generation: number }>
        >
      >(),
      settingsAtoms: new Map<EnvironmentId, Atom.Writable<ServerSettings | null>>(),
      sessionAtoms: new Map<
        EnvironmentId,
        Atom.Writable<AsyncResult.AsyncResult<AuthSessionState>>
      >(),
      envs: new Map<EnvironmentId, MockEnvState>(),
    },
    clientSettingsState: {
      value: null as ClientSettings | null,
      hydrated: true,
      listeners: new Set<() => void>(),
      hydrationListeners: new Set<() => void>(),
    },
    serverCommands: { updateSettings: Symbol("updateSettings") },
    serverUpdateCalls: [] as Array<{
      readonly environmentId: EnvironmentId;
      readonly patch: ServerSettingsPatch;
    }>,
  }),
);

function getConnectionAtom(environmentId: EnvironmentId) {
  let atom = registryState.connectionAtoms.get(environmentId);
  if (!atom) {
    atom = Atom.make<
      AsyncResult.AsyncResult<{ readonly phase: string; readonly generation: number }>
    >(AsyncResult.initial()).pipe(Atom.keepAlive);
    registryState.connectionAtoms.set(environmentId, atom);
  }
  return atom;
}

function getSettingsAtom(environmentId: EnvironmentId) {
  let atom = registryState.settingsAtoms.get(environmentId);
  if (!atom) {
    atom = Atom.make<ServerSettings | null>(null).pipe(Atom.keepAlive);
    registryState.settingsAtoms.set(environmentId, atom);
  }
  return atom;
}

function getSessionAtom(environmentId: EnvironmentId) {
  let atom = registryState.sessionAtoms.get(environmentId);
  if (!atom) {
    atom = Atom.make<AsyncResult.AsyncResult<AuthSessionState>>(AsyncResult.initial()).pipe(
      Atom.keepAlive,
    );
    registryState.sessionAtoms.set(environmentId, atom);
  }
  return atom;
}

vi.mock("../rpc/atomRegistry", () => ({
  appAtomRegistry: {
    get: (atom: Atom.Atom<unknown>) => registryState.registry!.get(atom),
    subscribe: (
      atom: Atom.Atom<unknown>,
      listener: (value: unknown) => void,
      options?: { readonly immediate?: boolean },
    ) => registryState.registry!.subscribe(atom, listener, options),
  },
}));
vi.mock("../connection/catalog", () => ({
  environmentCatalog: {
    get catalogValueAtom() {
      return registryState.catalogAtom!;
    },
    stateAtom: (environmentId: EnvironmentId) => getConnectionAtom(environmentId),
  },
}));
vi.mock("./server", () => ({
  serverEnvironment: {
    settingsValueAtom: (environmentId: EnvironmentId) => getSettingsAtom(environmentId),
    updateSettings: serverCommands.updateSettings,
  },
}));
vi.mock("./session", async () => {
  const { sessionGrantsScope } = await import("@t3tools/contracts");
  return {
    environmentSession: {
      sessionStateAtom: (environmentId: EnvironmentId) => getSessionAtom(environmentId),
    },
    sessionHasScope: (
      result: AsyncResult.AsyncResult<AuthSessionState, unknown>,
      scope: AuthEnvironmentScope,
    ) => {
      const session = AsyncResult.getOrElse(result, () => null);
      return result._tag !== "Failure" && session !== null && sessionGrantsScope(session, scope);
    },
  };
});
vi.mock("../hooks/useSettings", () => ({
  getClientSettings: () => clientSettingsState.value!,
  isClientSettingsHydrated: () => clientSettingsState.hydrated,
  persistClientSettingsUpdate: async (updateFn: (current: ClientSettings) => ClientSettings) => {
    if (!clientSettingsState.hydrated) {
      clientSettingsState.hydrated = true;
      for (const listener of clientSettingsState.hydrationListeners) listener();
    }
    const next = updateFn(clientSettingsState.value!);
    clientSettingsState.value = next;
    for (const listener of clientSettingsState.listeners) listener();
    return next;
  },
  subscribeClientSettings: (listener: () => void) => {
    clientSettingsState.listeners.add(listener);
    return () => {
      clientSettingsState.listeners.delete(listener);
    };
  },
  subscribeClientSettingsHydration: (listener: () => void) => {
    clientSettingsState.hydrationListeners.add(listener);
    return () => {
      clientSettingsState.hydrationListeners.delete(listener);
    };
  },
}));
vi.mock("@t3tools/client-runtime/state/runtime", () => ({
  runAtomCommand: async (
    _registry: unknown,
    command: unknown,
    request: {
      readonly environmentId: EnvironmentId;
      readonly input: { readonly patch?: ServerSettingsPatch };
    },
  ) => {
    if (command !== serverCommands.updateSettings) return { _tag: "Failure" };
    const patch = request.input.patch ?? {};
    serverUpdateCalls.push({ environmentId: request.environmentId, patch });
    const env = registryState.envs.get(request.environmentId);
    if (!env || env.settings === null) return { _tag: "Failure" };
    if (env.legacyServer) return { _tag: "Success", value: env.settings };
    const next: ServerSettings = { ...env.settings, ...patch } as ServerSettings;
    env.settings = next;
    registryState.registry!.set(getSettingsAtom(request.environmentId), next);
    return { _tag: "Success", value: next };
  },
}));

const envA = EnvironmentId.make("env-a");
const envB = EnvironmentId.make("env-b");

function setEnvironment(id: EnvironmentId, state: Partial<MockEnvState> = {}) {
  const next: MockEnvState = {
    phase: "connected",
    generation: 1,
    settings: DEFAULT_SERVER_SETTINGS,
    scopes: [AuthOrchestrationReadScope, AuthSettingsWriteScope],
    ...registryState.envs.get(id),
    ...state,
  };
  registryState.envs.set(id, next);
  const registry = registryState.registry!;
  registry.set(
    getConnectionAtom(id),
    AsyncResult.success({ phase: next.phase, generation: next.generation }),
  );
  registry.set(getSettingsAtom(id), next.settings);
  registry.set(
    getSessionAtom(id),
    AsyncResult.success({
      authenticated: true,
      auth: {
        policy: "desktop-managed-local" as const,
        bootstrapMethods: ["desktop-bootstrap"] as const,
        sessionMethods: ["bearer-access-token"] as const,
        sessionCookieName: "t3_session",
      },
      sessionMethod: "bearer-access-token" as const,
      scopes: next.scopes,
    } satisfies AuthSessionState),
  );
  registry.set(registryState.catalogAtom!, {
    entries: new Map(
      [...registryState.envs.keys()].map((envId) => [envId, { environmentId: envId }]),
    ),
  });
}

async function flushMicrotasks() {
  for (let index = 0; index < 6; index += 1) {
    await Promise.resolve();
  }
}

function setup(options: { clientSettings?: ClientSettings; hydrated?: boolean } = {}) {
  serverUpdateCalls.length = 0;
  registryState.registry = AtomRegistry.make();
  registryState.catalogAtom = Atom.make<{
    readonly entries: ReadonlyMap<EnvironmentId, { readonly environmentId: EnvironmentId }>;
  }>({ entries: new Map() }).pipe(Atom.keepAlive);
  registryState.connectionAtoms.clear();
  registryState.settingsAtoms.clear();
  registryState.sessionAtoms.clear();
  registryState.envs.clear();
  clientSettingsState.value = options.clientSettings ?? DEFAULT_CLIENT_SETTINGS;
  clientSettingsState.hydrated = options.hydrated ?? true;
  clientSettingsState.listeners.clear();
  clientSettingsState.hydrationListeners.clear();
}

describe("projectCollectionsSync", () => {
  it("pulls collections from a remote server onto a fresh device and merges offline server additions", async () => {
    setup();
    const { startProjectCollectionsSync, __resetProjectCollectionsSyncForTests } =
      await import("./projectCollectionsSync");
    __resetProjectCollectionsSyncForTests();

    const serverACollections = createProjectCollectionState(
      { collections: [], updatedAt: 0, deletedAt: {} },
      { id: "fe", name: "Frontend", projectKeys: ["repo:web"] },
      100,
    );
    setEnvironment(envA, {
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        sidebarProjectCollections: [...serverACollections.collections],
        sidebarProjectCollectionsUpdatedAt: serverACollections.updatedAt,
        sidebarProjectCollectionsDeletedAt: { ...serverACollections.deletedAt },
      },
    });

    const stop = startProjectCollectionsSync();
    await flushMicrotasks();

    expect(clientSettingsState.value?.sidebarProjectCollections.map((c) => c.id)).toEqual(["fe"]);
    expect(clientSettingsState.value?.sidebarProjectCollectionsUpdatedAt).toBe(100);

    // A second Tailscale machine reconnects with its own Backend collection created offline.
    const serverBCollections = createProjectCollectionState(
      { collections: [], updatedAt: 0, deletedAt: {} },
      { id: "be", name: "Backend", projectKeys: ["repo:api"] },
      200,
    );
    setEnvironment(envB, {
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        sidebarProjectCollections: [...serverBCollections.collections],
        sidebarProjectCollectionsUpdatedAt: serverBCollections.updatedAt,
        sidebarProjectCollectionsDeletedAt: { ...serverBCollections.deletedAt },
      },
    });
    await flushMicrotasks();

    expect(clientSettingsState.value?.sidebarProjectCollections.map((c) => c.id)).toEqual([
      "be",
      "fe",
    ]);
    expect(
      registryState.envs.get(envA)?.settings?.sidebarProjectCollections.map((c) => c.id),
    ).toEqual(["be", "fe"]);
    expect(
      registryState.envs.get(envB)?.settings?.sidebarProjectCollections.map((c) => c.id),
    ).toEqual(["be", "fe"]);

    stop();
  });

  it("migrates legacy local collections, broadcasts mutations/deletions, and avoids looping on legacy servers", async () => {
    const legacyClient: ClientSettings = {
      ...DEFAULT_CLIENT_SETTINGS,
      sidebarProjectCollections: [
        {
          id: "mobile",
          name: "Mobile",
          color: "emerald",
          projectKeys: ["repo:ios", "repo:android"],
        },
      ],
    };
    setup({ clientSettings: legacyClient });
    const {
      startProjectCollectionsSync,
      mutateProjectCollections,
      __resetProjectCollectionsSyncForTests,
    } = await import("./projectCollectionsSync");
    __resetProjectCollectionsSyncForTests();

    setEnvironment(envA);
    setEnvironment(envB, { legacyServer: true });

    const stop = startProjectCollectionsSync();
    await flushMicrotasks();

    // Legacy client migrated to updatedAt >= 1 and pushed to connected servers once.
    expect(clientSettingsState.value?.sidebarProjectCollectionsUpdatedAt).toBe(1);
    expect(
      registryState.envs.get(envA)?.settings?.sidebarProjectCollections.map((c) => c.id),
    ).toEqual(["mobile"]);
    // Legacy server drops unknown fields; we must push only once for this connection generation.
    expect(serverUpdateCalls.filter((call) => call.environmentId === envB)).toHaveLength(1);

    await mutateProjectCollections((current, now) =>
      moveProjectInCollectionState(current, "mobile", "repo:android", "up", now),
    );
    await flushMicrotasks();
    expect(
      registryState.envs.get(envA)?.settings?.sidebarProjectCollections[0]?.projectKeys,
    ).toEqual(["repo:android", "repo:ios"]);

    await mutateProjectCollections((current, now) =>
      deleteProjectCollectionState(current, "mobile", now),
    );
    await flushMicrotasks();
    expect(registryState.envs.get(envA)?.settings?.sidebarProjectCollections).toEqual([]);
    expect(
      registryState.envs.get(envA)?.settings?.sidebarProjectCollectionsDeletedAt,
    ).toHaveProperty("mobile");

    stop();
  });
});
