import {
  MAX_SIDEBAR_PROJECT_COLLECTION_NAME_LENGTH,
  MAX_SIDEBAR_PROJECT_COLLECTION_TOMBSTONES,
  MAX_SIDEBAR_PROJECT_COLLECTIONS,
  type ProjectIconColor,
  type ProjectIconOverride,
  type SidebarProjectCollection,
} from "@t3tools/contracts";

export const LEGACY_PROJECT_COLLECTIONS_TIMESTAMP = 1;

export interface ProjectCollectionsSyncState {
  readonly collections: readonly SidebarProjectCollection[];
  readonly updatedAt: number;
  readonly deletedAt: Readonly<Record<string, number>>;
}

// NUL-prefixed keys stay outside repository and path namespaces, matching SCRATCH_PROJECT_SCOPE_KEY.
const PROJECT_COLLECTION_SCOPE_PREFIX = "\0collection:";
const PROJECT_COLLECTION_EXPANSION_PREFIX = "\0collection-expanded:";

export function projectCollectionScopeKey(collectionId: string): string {
  return `${PROJECT_COLLECTION_SCOPE_PREFIX}${collectionId}`;
}

export function parseProjectCollectionScopeKey(key: string): string | null {
  if (!key.startsWith(PROJECT_COLLECTION_SCOPE_PREFIX)) return null;
  const id = key.slice(PROJECT_COLLECTION_SCOPE_PREFIX.length);
  return id.length > 0 ? id : null;
}

export function isProjectCollectionScopeKey(key: string): boolean {
  return parseProjectCollectionScopeKey(key) !== null;
}

export function projectCollectionExpansionKey(collectionId: string): string {
  return `${PROJECT_COLLECTION_EXPANSION_PREFIX}${collectionId}`;
}

function sanitizeCollectionName(name: string): string {
  return name.trim().slice(0, MAX_SIDEBAR_PROJECT_COLLECTION_NAME_LENGTH).trim();
}

function sanitizeProjectKeys(keys: ReadonlyArray<string>): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const key of keys) {
    const trimmed = key.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

function normalizeTimestamp(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function normalizeTombstones(
  tombstones: Readonly<Record<string, number>> | null | undefined,
): Record<string, number> {
  if (!tombstones || typeof tombstones !== "object") return {};
  const entries: Array<readonly [string, number]> = [];
  for (const [rawId, rawTs] of Object.entries(tombstones)) {
    const id = rawId.trim();
    const ts = normalizeTimestamp(rawTs);
    if (!id || ts === undefined) continue;
    entries.push([id, ts]);
  }
  entries.sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]));
  return Object.fromEntries(entries.slice(0, MAX_SIDEBAR_PROJECT_COLLECTION_TOMBSTONES));
}

export function nextProjectCollectionsTimestamp(currentUpdatedAt: number, now: number): number {
  const safeNow = normalizeTimestamp(now) ?? 0;
  const safeCurrent = normalizeTimestamp(currentUpdatedAt) ?? 0;
  return Math.max(
    Math.floor(safeNow),
    Math.floor(safeCurrent) + 1,
    LEGACY_PROJECT_COLLECTIONS_TIMESTAMP + 1,
  );
}

/**
 * Enforces the single-parent tree invariant: each project belongs to at most one
 * collection (first collection wins), so sidebar rows never duplicate across groups.
 */
export function normalizeProjectCollections(
  collections: ReadonlyArray<SidebarProjectCollection> | null | undefined,
): SidebarProjectCollection[] {
  if (!Array.isArray(collections)) return [];
  const seenIds = new Set<string>();
  const claimedProjectKeys = new Set<string>();
  const normalized: SidebarProjectCollection[] = [];

  for (const entry of collections) {
    if (normalized.length >= MAX_SIDEBAR_PROJECT_COLLECTIONS) break;
    const id = entry.id.trim();
    const name = sanitizeCollectionName(entry.name);
    if (!id || !name || seenIds.has(id)) continue;
    seenIds.add(id);

    const projectKeys: string[] = [];
    for (const key of sanitizeProjectKeys(entry.projectKeys)) {
      if (claimedProjectKeys.has(key)) continue;
      claimedProjectKeys.add(key);
      projectKeys.push(key);
    }

    const updatedAt = normalizeTimestamp(entry.updatedAt);

    normalized.push({
      id,
      name,
      ...(entry.color !== undefined ? { color: entry.color } : {}),
      ...(entry.icon !== undefined ? { icon: entry.icon } : {}),
      ...(updatedAt !== undefined ? { updatedAt } : {}),
      projectKeys,
    });
  }

  return normalized;
}

export function normalizeProjectCollectionsState(
  state: Partial<ProjectCollectionsSyncState> | null | undefined,
): ProjectCollectionsSyncState {
  return {
    collections: normalizeProjectCollections(state?.collections),
    updatedAt: normalizeTimestamp(state?.updatedAt) ?? 0,
    deletedAt: normalizeTombstones(state?.deletedAt),
  };
}

function areCollectionsEqual(
  left: readonly SidebarProjectCollection[],
  right: readonly SidebarProjectCollection[],
): boolean {
  if (left.length !== right.length) return false;
  return left.every((a, index) => {
    const b = right[index]!;
    if (
      a.id !== b.id ||
      a.name !== b.name ||
      a.color !== b.color ||
      a.updatedAt !== b.updatedAt ||
      a.projectKeys.length !== b.projectKeys.length ||
      JSON.stringify(a.icon ?? null) !== JSON.stringify(b.icon ?? null)
    ) {
      return false;
    }
    return a.projectKeys.every((key, keyIndex) => key === b.projectKeys[keyIndex]);
  });
}

function areTombstonesEqual(
  left: Readonly<Record<string, number>>,
  right: Readonly<Record<string, number>>,
): boolean {
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every((key) => left[key] === right[key]);
}

export function areProjectCollectionsStatesEqual(
  left: Partial<ProjectCollectionsSyncState> | null | undefined,
  right: Partial<ProjectCollectionsSyncState> | null | undefined,
): boolean {
  const normalizedLeft = normalizeProjectCollectionsState(left);
  const normalizedRight = normalizeProjectCollectionsState(right);
  return (
    normalizedLeft.updatedAt === normalizedRight.updatedAt &&
    areCollectionsEqual(normalizedLeft.collections, normalizedRight.collections) &&
    areTombstonesEqual(normalizedLeft.deletedAt, normalizedRight.deletedAt)
  );
}

export function findCollectionForProject(
  collections: ReadonlyArray<SidebarProjectCollection>,
  projectKey: string,
): SidebarProjectCollection | null {
  return collections.find((collection) => collection.projectKeys.includes(projectKey)) ?? null;
}

export function isProjectInAnyCollection(
  collections: ReadonlyArray<SidebarProjectCollection>,
  projectKey: string,
): boolean {
  return findCollectionForProject(collections, projectKey) !== null;
}

export function createProjectCollection(
  collections: ReadonlyArray<SidebarProjectCollection>,
  input: {
    readonly id: string;
    readonly name: string;
    readonly color?: ProjectIconColor | null | undefined;
    readonly icon?: ProjectIconOverride | null | undefined;
    readonly projectKeys?: ReadonlyArray<string> | undefined;
  },
): SidebarProjectCollection[] {
  const normalized = normalizeProjectCollections(collections);
  if (normalized.length >= MAX_SIDEBAR_PROJECT_COLLECTIONS) return normalized;
  const id = input.id.trim();
  const name = sanitizeCollectionName(input.name);
  if (!id || !name || normalized.some((collection) => collection.id === id)) {
    return normalized;
  }

  const claimed = new Set(sanitizeProjectKeys(input.projectKeys ?? []));
  const withoutClaimed = normalized.map((collection) =>
    collection.projectKeys.some((key) => claimed.has(key))
      ? {
          ...collection,
          projectKeys: collection.projectKeys.filter((key) => !claimed.has(key)),
        }
      : collection,
  );

  return [
    ...withoutClaimed,
    {
      id,
      name,
      ...(input.color != null ? { color: input.color } : {}),
      ...(input.icon != null ? { icon: input.icon } : {}),
      projectKeys: [...claimed],
    },
  ];
}

export function updateProjectCollection(
  collections: ReadonlyArray<SidebarProjectCollection>,
  collectionId: string,
  patch: {
    readonly name?: string | undefined;
    readonly color?: ProjectIconColor | null | undefined;
    readonly icon?: ProjectIconOverride | null | undefined;
    readonly projectKeys?: ReadonlyArray<string> | undefined;
  },
): SidebarProjectCollection[] {
  const normalized = normalizeProjectCollections(collections);
  const existing = normalized.find((collection) => collection.id === collectionId);
  if (!existing) return normalized;

  const nextName = patch.name !== undefined ? sanitizeCollectionName(patch.name) : existing.name;
  if (!nextName) return normalized;

  const nextColor =
    patch.color === null ? undefined : patch.color !== undefined ? patch.color : existing.color;
  const nextIcon =
    patch.icon === null ? undefined : patch.icon !== undefined ? patch.icon : existing.icon;
  const nextKeys =
    patch.projectKeys !== undefined ? sanitizeProjectKeys(patch.projectKeys) : existing.projectKeys;
  const claimedByTarget = new Set(nextKeys);

  return normalized.map((collection) => {
    if (collection.id === collectionId) {
      return {
        id: collection.id,
        name: nextName,
        ...(nextColor !== undefined ? { color: nextColor } : {}),
        ...(nextIcon !== undefined ? { icon: nextIcon } : {}),
        projectKeys: nextKeys,
      };
    }
    if (patch.projectKeys === undefined) return collection;
    if (!collection.projectKeys.some((key) => claimedByTarget.has(key))) return collection;
    return {
      ...collection,
      projectKeys: collection.projectKeys.filter((key) => !claimedByTarget.has(key)),
    };
  });
}

export function deleteProjectCollection(
  collections: ReadonlyArray<SidebarProjectCollection>,
  collectionId: string,
): SidebarProjectCollection[] {
  const normalized = normalizeProjectCollections(collections);
  return normalized.filter((collection) => collection.id !== collectionId);
}

export function assignProjectToCollection(
  collections: ReadonlyArray<SidebarProjectCollection>,
  projectKey: string,
  targetCollectionId: string | null,
): SidebarProjectCollection[] {
  const trimmedKey = projectKey.trim();
  if (!trimmedKey) return normalizeProjectCollections(collections);
  const normalized = normalizeProjectCollections(collections);
  if (
    targetCollectionId !== null &&
    !normalized.some((collection) => collection.id === targetCollectionId)
  ) {
    return normalized;
  }

  return normalized.map((collection) => {
    const hasKey = collection.projectKeys.includes(trimmedKey);
    if (collection.id === targetCollectionId) {
      return hasKey
        ? collection
        : { ...collection, projectKeys: [...collection.projectKeys, trimmedKey] };
    }
    return hasKey
      ? {
          ...collection,
          projectKeys: collection.projectKeys.filter((key) => key !== trimmedKey),
        }
      : collection;
  });
}

type CollectionMove =
  | "up"
  | "down"
  | { readonly targetId: string; readonly edge: "before" | "after" };

function collectionMoveIndex(
  ids: readonly string[],
  from: number,
  move: CollectionMove,
  visibleIds?: readonly string[],
): number {
  if (typeof move === "object") {
    const target = ids.indexOf(move.targetId);
    if (target < 0 || target === from) return from;
    return target + (move.edge === "after" ? 1 : 0) - (from < target ? 1 : 0);
  }
  const step = move === "up" ? -1 : 1;
  const visible = visibleIds && new Set(visibleIds);
  for (let i = from + step; i >= 0 && i < ids.length; i += step) {
    if (!visible || visible.has(ids[i]!)) return i;
  }
  return from;
}

export function moveProjectCollection(
  collections: ReadonlyArray<SidebarProjectCollection>,
  collectionId: string,
  move: CollectionMove,
): SidebarProjectCollection[] {
  const normalized = normalizeProjectCollections(collections);
  const index = normalized.findIndex((collection) => collection.id === collectionId);
  if (index === -1) return normalized;
  const targetIndex = collectionMoveIndex(
    normalized.map((entry) => entry.id),
    index,
    move,
  );
  if (targetIndex === index) return normalized;
  const next = [...normalized];
  const [moved] = next.splice(index, 1);
  next.splice(targetIndex, 0, moved!);
  return next;
}

export function moveProjectInCollection(
  collections: ReadonlyArray<SidebarProjectCollection>,
  collectionId: string,
  projectKey: string,
  move: CollectionMove,
  visibleProjectKeys?: ReadonlyArray<string>,
): SidebarProjectCollection[] {
  const normalized = normalizeProjectCollections(collections);
  const collection = normalized.find((entry) => entry.id === collectionId);
  if (!collection) return normalized;

  const trimmedKey = projectKey.trim();
  const fromIndex = collection.projectKeys.indexOf(trimmedKey);
  if (fromIndex === -1) return normalized;

  const targetIndex = collectionMoveIndex(
    collection.projectKeys,
    fromIndex,
    move,
    visibleProjectKeys,
  );
  if (targetIndex === fromIndex) return normalized;

  const nextKeys = [...collection.projectKeys];
  const [moved] = nextKeys.splice(fromIndex, 1);
  nextKeys.splice(targetIndex, 0, moved!);

  return normalized.map((entry) =>
    entry.id === collectionId ? { ...entry, projectKeys: nextKeys } : entry,
  );
}

function stableCollectionTieSignature(collection: SidebarProjectCollection): string {
  return JSON.stringify([
    collection.id,
    collection.name,
    collection.color ?? null,
    collection.icon ?? null,
    collection.projectKeys,
  ]);
}

interface CollectionMergeCandidate {
  readonly collection: SidebarProjectCollection;
  readonly effectiveUpdatedAt: number;
}

function compareCollectionCandidates(
  left: CollectionMergeCandidate,
  right: CollectionMergeCandidate,
): number {
  if (left.effectiveUpdatedAt !== right.effectiveUpdatedAt) {
    return right.effectiveUpdatedAt - left.effectiveUpdatedAt;
  }
  if (left.collection.projectKeys.length !== right.collection.projectKeys.length) {
    return right.collection.projectKeys.length - left.collection.projectKeys.length;
  }
  const leftHasIcon = left.collection.icon !== undefined ? 1 : 0;
  const rightHasIcon = right.collection.icon !== undefined ? 1 : 0;
  if (leftHasIcon !== rightHasIcon) {
    return rightHasIcon - leftHasIcon;
  }
  const leftHasColor = left.collection.color !== undefined ? 1 : 0;
  const rightHasColor = right.collection.color !== undefined ? 1 : 0;
  if (leftHasColor !== rightHasColor) {
    return rightHasColor - leftHasColor;
  }
  return stableCollectionTieSignature(left.collection).localeCompare(
    stableCollectionTieSignature(right.collection),
  );
}

function effectiveReplicaUpdatedAt(state: ProjectCollectionsSyncState): number {
  if (state.updatedAt > 0) return state.updatedAt;
  if (state.collections.length > 0 || Object.keys(state.deletedAt).length > 0) {
    return LEGACY_PROJECT_COLLECTIONS_TIMESTAMP;
  }
  return 0;
}

function effectiveCollectionUpdatedAt(
  collection: SidebarProjectCollection,
  replicaUpdatedAt: number,
): number {
  return (
    normalizeTimestamp(collection.updatedAt) ??
    (replicaUpdatedAt > 0 ? replicaUpdatedAt : LEGACY_PROJECT_COLLECTIONS_TIMESTAMP)
  );
}

function normalizeCollectionNameKey(name: string): string {
  return name.trim().toLocaleLowerCase();
}

function replicaOrderSignature(state: ProjectCollectionsSyncState): string {
  return JSON.stringify(
    state.collections.map((collection) => stableCollectionTieSignature(collection)),
  );
}

/**
 * Symmetrically merges collection states from local and connected environments using
 * collection-level LWW, deletion tombstones, cross-device same-name consolidation, and
 * single-parent project ownership resolution.
 */
export function mergeProjectCollectionsStates(
  replicas: ReadonlyArray<Partial<ProjectCollectionsSyncState> | null | undefined>,
): ProjectCollectionsSyncState {
  const normalizedReplicas = replicas.map(normalizeProjectCollectionsState);
  if (normalizedReplicas.length === 0) {
    return { collections: [], updatedAt: 0, deletedAt: {} };
  }

  const mergedDeletedAt: Record<string, number> = {};
  for (const replica of normalizedReplicas) {
    for (const [id, deletedTs] of Object.entries(replica.deletedAt)) {
      mergedDeletedAt[id] = Math.max(mergedDeletedAt[id] ?? 0, deletedTs);
    }
  }

  const candidatesById = new Map<string, CollectionMergeCandidate[]>();
  const coOccurringLiveIds = new Map<string, Set<string>>();

  for (const replica of normalizedReplicas) {
    const replicaTs = effectiveReplicaUpdatedAt(replica);
    const liveIdsInReplica: string[] = [];

    for (const collection of replica.collections) {
      const colTs = effectiveCollectionUpdatedAt(collection, replicaTs);
      const deletedTs = mergedDeletedAt[collection.id] ?? 0;
      if (colTs <= deletedTs) continue;

      liveIdsInReplica.push(collection.id);
      const bucket = candidatesById.get(collection.id);
      const candidate: CollectionMergeCandidate = {
        collection,
        effectiveUpdatedAt: colTs,
      };
      if (bucket) {
        bucket.push(candidate);
      } else {
        candidatesById.set(collection.id, [candidate]);
      }
    }

    for (const id of liveIdsInReplica) {
      let peers = coOccurringLiveIds.get(id);
      if (!peers) {
        peers = new Set<string>();
        coOccurringLiveIds.set(id, peers);
      }
      for (const otherId of liveIdsInReplica) {
        if (otherId !== id) peers.add(otherId);
      }
    }
  }

  const resolvedById = new Map<string, CollectionMergeCandidate>();
  for (const [id, candidates] of candidatesById) {
    const sorted = [...candidates].sort(compareCollectionCandidates);
    const winner = sorted[0]!;
    const mergedKeys = [...winner.collection.projectKeys];
    const seenKeys = new Set(mergedKeys);

    // On exact timestamp ties (such as legacy migrations), union projects symmetrically.
    for (const candidate of sorted.slice(1)) {
      if (candidate.effectiveUpdatedAt !== winner.effectiveUpdatedAt) break;
      for (const key of candidate.collection.projectKeys) {
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        mergedKeys.push(key);
      }
    }

    resolvedById.set(id, {
      effectiveUpdatedAt: winner.effectiveUpdatedAt,
      collection: {
        ...winner.collection,
        updatedAt: winner.effectiveUpdatedAt,
        projectKeys: mergedKeys,
      },
    });
  }

  // Merge same-name collections with distinct IDs only if they never co-occurred on one device.
  const idRemap = new Map<string, string>();
  const resolvedByName = new Map<string, CollectionMergeCandidate[]>();
  for (const candidate of resolvedById.values()) {
    const nameKey = normalizeCollectionNameKey(candidate.collection.name);
    const group = resolvedByName.get(nameKey);
    if (group) {
      group.push(candidate);
    } else {
      resolvedByName.set(nameKey, [candidate]);
    }
  }

  const consolidated = new Map<string, CollectionMergeCandidate>();
  for (const group of resolvedByName.values()) {
    if (group.length <= 1) {
      for (const candidate of group) {
        consolidated.set(candidate.collection.id, candidate);
      }
      continue;
    }
    const anyCoOccur = group.some((candidate) => {
      const peers = coOccurringLiveIds.get(candidate.collection.id);
      return group.some((other) => other !== candidate && peers?.has(other.collection.id));
    });
    if (anyCoOccur) {
      for (const candidate of group) {
        consolidated.set(candidate.collection.id, candidate);
      }
      continue;
    }

    const sorted = [...group].sort(compareCollectionCandidates);
    const winner = sorted[0]!;
    const mergedKeys = [...winner.collection.projectKeys];
    const seenKeys = new Set(mergedKeys);
    for (const loser of sorted.slice(1)) {
      for (const key of loser.collection.projectKeys) {
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        mergedKeys.push(key);
      }
      idRemap.set(loser.collection.id, winner.collection.id);
      const tombstoneTs = Math.max(winner.effectiveUpdatedAt, loser.effectiveUpdatedAt);
      mergedDeletedAt[loser.collection.id] = Math.max(
        mergedDeletedAt[loser.collection.id] ?? 0,
        tombstoneTs,
      );
    }
    consolidated.set(winner.collection.id, {
      effectiveUpdatedAt: winner.effectiveUpdatedAt,
      collection: {
        ...winner.collection,
        updatedAt: winner.effectiveUpdatedAt,
        projectKeys: mergedKeys,
      },
    });
  }

  // Order surviving collections deterministically from the newest replica first.
  const rankedReplicas = normalizedReplicas
    .map((replica) => ({
      replica,
      effectiveTs: effectiveReplicaUpdatedAt(replica),
      liveCount: replica.collections.filter((collection) =>
        consolidated.has(idRemap.get(collection.id) ?? collection.id),
      ).length,
      signature: replicaOrderSignature(replica),
    }))
    .sort((left, right) => {
      if (left.effectiveTs !== right.effectiveTs) return right.effectiveTs - left.effectiveTs;
      if (left.liveCount !== right.liveCount) return right.liveCount - left.liveCount;
      return left.signature.localeCompare(right.signature);
    });

  const orderedIds: string[] = [];
  const seenOrderedIds = new Set<string>();
  for (const ranked of rankedReplicas) {
    for (const entry of ranked.replica.collections) {
      const canonicalId = idRemap.get(entry.id) ?? entry.id;
      if (!consolidated.has(canonicalId) || seenOrderedIds.has(canonicalId)) continue;
      seenOrderedIds.add(canonicalId);
      orderedIds.push(canonicalId);
    }
  }
  for (const id of consolidated.keys()) {
    if (!seenOrderedIds.has(id)) {
      seenOrderedIds.add(id);
      orderedIds.push(id);
    }
  }

  const orderedCandidates = orderedIds
    .slice(0, MAX_SIDEBAR_PROJECT_COLLECTIONS)
    .map((id, index) => ({ candidate: consolidated.get(id)!, orderIndex: index }));

  // Enforce single-parent project membership by preferring the most recently updated collection.
  const claimedProjectKeys = new Set<string>();
  const filteredKeysById = new Map<string, string[]>();
  const ownershipPriority = [...orderedCandidates].sort((left, right) => {
    if (left.candidate.effectiveUpdatedAt !== right.candidate.effectiveUpdatedAt) {
      return right.candidate.effectiveUpdatedAt - left.candidate.effectiveUpdatedAt;
    }
    return left.orderIndex - right.orderIndex;
  });

  for (const { candidate } of ownershipPriority) {
    const kept: string[] = [];
    for (const key of candidate.collection.projectKeys) {
      if (claimedProjectKeys.has(key)) continue;
      claimedProjectKeys.add(key);
      kept.push(key);
    }
    filteredKeysById.set(candidate.collection.id, kept);
  }

  const collections: SidebarProjectCollection[] = orderedCandidates.map(({ candidate }) => ({
    id: candidate.collection.id,
    name: candidate.collection.name,
    ...(candidate.collection.color !== undefined ? { color: candidate.collection.color } : {}),
    ...(candidate.collection.icon !== undefined ? { icon: candidate.collection.icon } : {}),
    ...(candidate.collection.updatedAt !== undefined
      ? { updatedAt: candidate.collection.updatedAt }
      : {}),
    projectKeys: filteredKeysById.get(candidate.collection.id) ?? [],
  }));

  const prunedDeletedAt = normalizeTombstones(mergedDeletedAt);
  const maxReplicaTs = normalizedReplicas.reduce(
    (maxTs, replica) => Math.max(maxTs, effectiveReplicaUpdatedAt(replica)),
    0,
  );
  const maxLiveOrTombstoneTs = Math.max(
    maxReplicaTs,
    ...collections.map((collection) => collection.updatedAt ?? 0),
    ...Object.values(prunedDeletedAt),
  );

  return {
    collections,
    updatedAt: maxLiveOrTombstoneTs,
    deletedAt: prunedDeletedAt,
  };
}

function stampCollectionChanges(
  before: readonly SidebarProjectCollection[],
  after: readonly SidebarProjectCollection[],
  timestamp: number,
  alwaysStampIds: ReadonlySet<string>,
): SidebarProjectCollection[] {
  const beforeById = new Map(before.map((collection) => [collection.id, collection] as const));
  return after.map((collection) => {
    const previous = beforeById.get(collection.id);
    const changed =
      alwaysStampIds.has(collection.id) ||
      previous === undefined ||
      !areCollectionsEqual([previous], [collection]);
    return changed ? { ...collection, updatedAt: timestamp } : collection;
  });
}

export function createProjectCollectionState(
  state: ProjectCollectionsSyncState,
  input: Parameters<typeof createProjectCollection>[1],
  now: number,
): ProjectCollectionsSyncState {
  const normalized = normalizeProjectCollectionsState(state);
  const nextCollections = createProjectCollection(normalized.collections, input);
  if (areCollectionsEqual(normalized.collections, nextCollections)) return normalized;
  const nextDeletedAt = { ...normalized.deletedAt };
  delete nextDeletedAt[input.id.trim()];
  return {
    collections: stampCollectionChanges(
      normalized.collections,
      nextCollections,
      now,
      new Set([input.id.trim()]),
    ),
    updatedAt: now,
    deletedAt: normalizeTombstones(nextDeletedAt),
  };
}

export function updateProjectCollectionState(
  state: ProjectCollectionsSyncState,
  collectionId: string,
  patch: Parameters<typeof updateProjectCollection>[2],
  now: number,
): ProjectCollectionsSyncState {
  const normalized = normalizeProjectCollectionsState(state);
  const nextCollections = updateProjectCollection(normalized.collections, collectionId, patch);
  const stamped = stampCollectionChanges(
    normalized.collections,
    nextCollections,
    now,
    new Set([collectionId]),
  );
  return {
    collections: stamped,
    updatedAt: now,
    deletedAt: normalized.deletedAt,
  };
}

export function deleteProjectCollectionState(
  state: ProjectCollectionsSyncState,
  collectionId: string,
  now: number,
): ProjectCollectionsSyncState {
  const normalized = normalizeProjectCollectionsState(state);
  const trimmedId = collectionId.trim();
  const nextCollections = deleteProjectCollection(normalized.collections, trimmedId);
  return {
    collections: nextCollections,
    updatedAt: now,
    deletedAt: normalizeTombstones({ ...normalized.deletedAt, [trimmedId]: now }),
  };
}

export function assignProjectToCollectionState(
  state: ProjectCollectionsSyncState,
  projectKey: string,
  targetCollectionId: string | null,
  now: number,
): ProjectCollectionsSyncState {
  const normalized = normalizeProjectCollectionsState(state);
  const nextCollections = assignProjectToCollection(
    normalized.collections,
    projectKey,
    targetCollectionId,
  );
  if (areCollectionsEqual(normalized.collections, nextCollections)) return normalized;
  return {
    collections: stampCollectionChanges(
      normalized.collections,
      nextCollections,
      now,
      new Set<string>(),
    ),
    updatedAt: now,
    deletedAt: normalized.deletedAt,
  };
}

export function moveProjectCollectionState(
  state: ProjectCollectionsSyncState,
  collectionId: string,
  move: CollectionMove,
  now: number,
): ProjectCollectionsSyncState {
  const normalized = normalizeProjectCollectionsState(state);
  const nextCollections = moveProjectCollection(normalized.collections, collectionId, move);
  if (areCollectionsEqual(normalized.collections, nextCollections)) return normalized;
  return {
    collections: nextCollections,
    updatedAt: now,
    deletedAt: normalized.deletedAt,
  };
}

export function moveProjectInCollectionState(
  state: ProjectCollectionsSyncState,
  collectionId: string,
  projectKey: string,
  move: CollectionMove,
  now: number,
  visibleProjectKeys?: ReadonlyArray<string>,
): ProjectCollectionsSyncState {
  const normalized = normalizeProjectCollectionsState(state);
  const nextCollections = moveProjectInCollection(
    normalized.collections,
    collectionId,
    projectKey,
    move,
    visibleProjectKeys,
  );
  if (areCollectionsEqual(normalized.collections, nextCollections)) return normalized;
  return {
    collections: stampCollectionChanges(
      normalized.collections,
      nextCollections,
      now,
      new Set([collectionId]),
    ),
    updatedAt: now,
    deletedAt: normalized.deletedAt,
  };
}

export function removeCollectionScopeKeys(
  scopeKeys: ReadonlyArray<string>,
  collectionId: string,
): string[] {
  const scopeKey = projectCollectionScopeKey(collectionId);
  return scopeKeys.filter((key) => key !== scopeKey);
}

export interface ResolvedProjectScopeSelection<
  TGroup extends { readonly projectKey: string; readonly archived: boolean },
> {
  readonly scopeKeys: readonly string[];
  readonly selectedCollections: readonly SidebarProjectCollection[];
  readonly activeCollection: SidebarProjectCollection | null;
  readonly scopedProjectGroups: readonly TGroup[];
  readonly hasActiveScope: boolean;
  readonly isFilteredToIndividualProjects: boolean;
}

export function resolveProjectCollectionScope<
  TGroup extends { readonly projectKey: string; readonly archived: boolean },
>(input: {
  readonly groups: ReadonlyArray<TGroup>;
  readonly collections: ReadonlyArray<SidebarProjectCollection>;
  readonly persistedScopeKeys: ReadonlyArray<string>;
  readonly resolveProjectKeys: (keys: ReadonlyArray<string>) => readonly string[];
}): ResolvedProjectScopeSelection<TGroup> {
  const collectionById = new Map(
    input.collections.map((collection) => [collection.id, collection] as const),
  );
  const rawCollectionIds: string[] = [];
  const rawProjectKeys: string[] = [];

  for (const key of input.persistedScopeKeys) {
    const collectionId = parseProjectCollectionScopeKey(key);
    if (collectionId !== null) {
      if (collectionById.has(collectionId) && !rawCollectionIds.includes(collectionId)) {
        rawCollectionIds.push(collectionId);
      }
    } else {
      rawProjectKeys.push(key);
    }
  }

  const archivedProjectKeys = new Set(
    input.groups.filter((group) => group.archived).map((group) => group.projectKey),
  );
  const resolvedProjectKeys = input
    .resolveProjectKeys(rawProjectKeys)
    .filter((key) => !archivedProjectKeys.has(key));

  const selectedCollections = rawCollectionIds.map((id) => collectionById.get(id)!);
  const expandedProjectKeySet = new Set<string>(resolvedProjectKeys);
  for (const collection of selectedCollections) {
    for (const key of collection.projectKeys) {
      if (!archivedProjectKeys.has(key)) {
        expandedProjectKeySet.add(key);
      }
    }
  }

  const scopedProjectGroups = input.groups.filter(
    (group) => !group.archived && expandedProjectKeySet.has(group.projectKey),
  );
  const scopeKeys = [
    ...selectedCollections.map((collection) => projectCollectionScopeKey(collection.id)),
    ...resolvedProjectKeys,
  ];
  const activeCollection =
    selectedCollections.length === 1 && resolvedProjectKeys.length === 0
      ? (selectedCollections[0] ?? null)
      : null;

  return {
    scopeKeys,
    selectedCollections,
    activeCollection,
    scopedProjectGroups,
    hasActiveScope: selectedCollections.length > 0 || scopedProjectGroups.length > 0,
    isFilteredToIndividualProjects:
      resolvedProjectKeys.length > 0 && selectedCollections.length === 0,
  };
}

export type SidebarFolderTreeNode<TFolder> =
  | {
      readonly kind: "collection";
      readonly collection: SidebarProjectCollection;
      readonly folders: readonly TFolder[];
    }
  | {
      readonly kind: "project";
      readonly folder: TFolder;
    };

/**
 * Organizes project folders into a 2-level folder tree (Collection -> Project)
 * while keeping empty collections untouched when no collections are configured.
 */
export function buildSidebarFolderTree<
  TFolder extends {
    readonly group: { readonly projectKey: string; readonly archived: boolean };
  },
>(input: {
  readonly collections: ReadonlyArray<SidebarProjectCollection>;
  readonly folders: ReadonlyArray<TFolder>;
  readonly activeCollectionId: string | null;
  readonly isFilteredToIndividualProjects: boolean;
  readonly selectedCollectionIds?: ReadonlyArray<string> | undefined;
}): SidebarFolderTreeNode<TFolder>[] {
  if (input.collections.length === 0 || input.isFilteredToIndividualProjects) {
    return input.folders.map((folder) => ({ kind: "project", folder }));
  }

  const folderByProjectKey = new Map(
    input.folders.map((folder) => [folder.group.projectKey, folder] as const),
  );

  if (input.activeCollectionId !== null) {
    const active = input.collections.find(
      (collection) => collection.id === input.activeCollectionId,
    );
    if (!active) {
      return input.folders.map((folder) => ({ kind: "project", folder }));
    }
    const matching: TFolder[] = [];
    const seen = new Set<string>();
    for (const key of active.projectKeys) {
      if (seen.has(key)) continue;
      const folder = folderByProjectKey.get(key);
      if (folder) {
        seen.add(key);
        matching.push(folder);
      }
    }
    return [{ kind: "collection", collection: active, folders: matching }];
  }

  const selectedSet =
    input.selectedCollectionIds && input.selectedCollectionIds.length > 0
      ? new Set(input.selectedCollectionIds)
      : null;

  const nodes: SidebarFolderTreeNode<TFolder>[] = [];
  const consumedProjectKeys = new Set<string>();

  for (const collection of input.collections) {
    if (selectedSet !== null && !selectedSet.has(collection.id)) continue;
    const matching: TFolder[] = [];
    for (const key of collection.projectKeys) {
      if (consumedProjectKeys.has(key)) continue;
      const folder = folderByProjectKey.get(key);
      if (folder) {
        matching.push(folder);
        consumedProjectKeys.add(key);
      }
    }
    nodes.push({ kind: "collection", collection, folders: matching });
  }

  for (const folder of input.folders) {
    if (!consumedProjectKeys.has(folder.group.projectKey)) {
      nodes.push({ kind: "project", folder });
    }
  }

  return nodes;
}
