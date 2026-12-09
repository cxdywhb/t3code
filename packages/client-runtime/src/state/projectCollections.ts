import {
  MAX_SIDEBAR_PROJECT_COLLECTION_NAME_LENGTH,
  MAX_SIDEBAR_PROJECT_COLLECTIONS,
  type ProjectIconColor,
  type ProjectIconOverride,
  type SidebarProjectCollection,
} from "@t3tools/contracts";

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

    normalized.push({
      id,
      name,
      ...(entry.color !== undefined ? { color: entry.color } : {}),
      ...(entry.icon !== undefined ? { icon: entry.icon } : {}),
      projectKeys,
    });
  }

  return normalized;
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

export function moveProjectCollection(
  collections: ReadonlyArray<SidebarProjectCollection>,
  collectionId: string,
  direction: "up" | "down",
): SidebarProjectCollection[] {
  const normalized = normalizeProjectCollections(collections);
  const index = normalized.findIndex((collection) => collection.id === collectionId);
  if (index === -1) return normalized;
  const targetIndex = direction === "up" ? index - 1 : index + 1;
  if (targetIndex < 0 || targetIndex >= normalized.length) return normalized;
  const next = [...normalized];
  const [moved] = next.splice(index, 1);
  next.splice(targetIndex, 0, moved!);
  return next;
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

  if (input.activeCollectionId !== null) {
    const active = input.collections.find(
      (collection) => collection.id === input.activeCollectionId,
    );
    if (!active) {
      return input.folders.map((folder) => ({ kind: "project", folder }));
    }
    const memberSet = new Set(active.projectKeys);
    const matching = input.folders.filter((folder) => memberSet.has(folder.group.projectKey));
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
    const memberSet = new Set(collection.projectKeys);
    const matching: TFolder[] = [];
    for (const folder of input.folders) {
      if (memberSet.has(folder.group.projectKey)) {
        matching.push(folder);
        consumedProjectKeys.add(folder.group.projectKey);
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
