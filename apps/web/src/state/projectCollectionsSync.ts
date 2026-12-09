import { useAtomValue } from "@effect/atom-react";
import {
  areProjectCollectionsStatesEqual,
  mergeProjectCollectionsStates,
  nextProjectCollectionsTimestamp,
  normalizeProjectCollectionsState,
  type ProjectCollectionsSyncState,
} from "@t3tools/client-runtime/state/project-collections";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  AuthSettingsWriteScope,
  type ClientSettings,
  type EnvironmentId,
} from "@t3tools/contracts";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import {
  getClientSettings,
  isClientSettingsHydrated,
  persistClientSettingsUpdate,
  subscribeClientSettings,
  subscribeClientSettingsHydration,
} from "../hooks/useSettings";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { serverEnvironment } from "./server";
import { environmentSession, sessionHasScope } from "./session";

interface ProjectCollectionSyncServer {
  readonly environmentId: EnvironmentId;
  /** Null while disconnected. */
  readonly generation: number | null;
  /** Null until the server's settings load. */
  readonly state: ProjectCollectionsSyncState | null;
  readonly canWriteSettings: boolean;
}

function readCollectionStateFromSettings(
  settings: Pick<
    ClientSettings,
    | "sidebarProjectCollections"
    | "sidebarProjectCollectionsUpdatedAt"
    | "sidebarProjectCollectionsDeletedAt"
  >,
): ProjectCollectionsSyncState {
  return normalizeProjectCollectionsState({
    collections: settings.sidebarProjectCollections,
    updatedAt: settings.sidebarProjectCollectionsUpdatedAt,
    deletedAt: settings.sidebarProjectCollectionsDeletedAt,
  });
}

function collectionStateDigest(state: ProjectCollectionsSyncState): string {
  return JSON.stringify(state);
}

const projectCollectionServersAtom = Atom.make((get): ReadonlyArray<ProjectCollectionSyncServer> =>
  [...get(environmentCatalog.catalogValueAtom).entries.keys()].map((environmentId) => {
    const settings = get(serverEnvironment.settingsValueAtom(environmentId));
    return {
      environmentId,
      generation: Option.match(
        AsyncResult.value(get(environmentCatalog.stateAtom(environmentId))),
        {
          onNone: () => null,
          onSome: (connection) => (connection.phase === "connected" ? connection.generation : null),
        },
      ),
      state: settings === null ? null : readCollectionStateFromSettings(settings),
      canWriteSettings: sessionHasScope(
        get(environmentSession.sessionStateAtom(environmentId)),
        AuthSettingsWriteScope,
      ),
    };
  }),
).pipe(Atom.withEquality(Equal.equals), Atom.withLabel("web-project-collections-sync-servers"));

const connectedCollectionSyncCountAtom = Atom.make(
  (get) =>
    get(projectCollectionServersAtom).filter(
      (server) => server.generation !== null && server.state !== null,
    ).length,
).pipe(Atom.withLabel("web-connected-collection-sync-count"));

export function useConnectedCollectionSyncCount(): number {
  return useAtomValue(connectedCollectionSyncCountAtom);
}

let clientWriteInFlight = false;
let pendingResyncAfterClientWrite = false;
let syncInProgress = false;
let syncQueued = false;
// Track last attempted (generation, digest) so an older server dropping unknown fields does not loop.
const lastPushedByEnvironment = new Map<
  EnvironmentId,
  { readonly generation: number; readonly digest: string }
>();

function readConnectedServerStates(): ProjectCollectionsSyncState[] {
  return appAtomRegistry
    .get(projectCollectionServersAtom)
    .flatMap((server) =>
      server.generation !== null && server.state !== null ? [server.state] : [],
    );
}

function runSyncProjectCollectionsPass(): void {
  if (!isClientSettingsHydrated()) return;

  const servers = appAtomRegistry.get(projectCollectionServersAtom);
  const localState = readCollectionStateFromSettings(getClientSettings());
  const connectedReplicas = servers.flatMap((server) =>
    server.generation !== null && server.state !== null ? [server.state] : [],
  );
  const merged = mergeProjectCollectionsStates([localState, ...connectedReplicas]);

  if (!areProjectCollectionsStatesEqual(localState, merged)) {
    if (clientWriteInFlight) {
      pendingResyncAfterClientWrite = true;
    } else {
      clientWriteInFlight = true;
      let writeSucceeded = false;
      void persistClientSettingsUpdate((current) => {
        const latestLocal = readCollectionStateFromSettings(current);
        const recomputed = mergeProjectCollectionsStates([
          latestLocal,
          ...readConnectedServerStates(),
        ]);
        if (areProjectCollectionsStatesEqual(latestLocal, recomputed)) {
          return current;
        }
        return {
          ...current,
          sidebarProjectCollections: [...recomputed.collections],
          sidebarProjectCollectionsUpdatedAt: recomputed.updatedAt,
          sidebarProjectCollectionsDeletedAt: { ...recomputed.deletedAt },
        };
      })
        .then(() => {
          writeSucceeded = true;
        })
        .catch(() => undefined)
        .finally(() => {
          clientWriteInFlight = false;
          if (pendingResyncAfterClientWrite) {
            pendingResyncAfterClientWrite = false;
            if (writeSucceeded) {
              syncProjectCollections();
            }
          }
        });
    }
  }

  const mergedDigest = collectionStateDigest(merged);
  for (const server of servers) {
    if (server.generation === null || server.state === null || !server.canWriteSettings) continue;
    if (areProjectCollectionsStatesEqual(server.state, merged)) continue;
    const previous = lastPushedByEnvironment.get(server.environmentId);
    if (previous?.generation === server.generation && previous.digest === mergedDigest) {
      continue;
    }
    lastPushedByEnvironment.set(server.environmentId, {
      generation: server.generation,
      digest: mergedDigest,
    });
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.updateSettings,
      {
        environmentId: server.environmentId,
        input: {
          patch: {
            sidebarProjectCollections: [...merged.collections],
            sidebarProjectCollectionsUpdatedAt: merged.updatedAt,
            sidebarProjectCollectionsDeletedAt: { ...merged.deletedAt },
          },
        },
      },
      { label: "sync project collections", reportFailure: false, reportDefect: false },
    );
  }
}

function syncProjectCollections(): void {
  if (syncInProgress) {
    syncQueued = true;
    return;
  }
  syncInProgress = true;
  try {
    do {
      syncQueued = false;
      runSyncProjectCollectionsPass();
    } while (syncQueued);
  } finally {
    syncInProgress = false;
  }
}

/** Keeps project collections synchronized between local client settings and every connected server. */
export function startProjectCollectionsSync(): () => void {
  const unsubscribes = [
    appAtomRegistry.subscribe(projectCollectionServersAtom, syncProjectCollections),
    subscribeClientSettings(syncProjectCollections),
    subscribeClientSettingsHydration(syncProjectCollections),
  ];
  syncProjectCollections();
  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
}

/** Applies a collection state mutation locally with a monotonic timestamp and triggers server sync. */
export function mutateProjectCollections(
  updater: (current: ProjectCollectionsSyncState, now: number) => ProjectCollectionsSyncState,
): Promise<ClientSettings> {
  return persistClientSettingsUpdate((current) => {
    const currentState = readCollectionStateFromSettings(current);
    const now = nextProjectCollectionsTimestamp(currentState.updatedAt, Date.now());
    const nextState = normalizeProjectCollectionsState(updater(currentState, now));
    return {
      ...current,
      sidebarProjectCollections: [...nextState.collections],
      sidebarProjectCollectionsUpdatedAt: nextState.updatedAt,
      sidebarProjectCollectionsDeletedAt: { ...nextState.deletedAt },
    };
  });
}

export function __resetProjectCollectionsSyncForTests(): void {
  clientWriteInFlight = false;
  pendingResyncAfterClientWrite = false;
  syncInProgress = false;
  syncQueued = false;
  lastPushedByEnvironment.clear();
}
