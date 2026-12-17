import { describe, expect, it } from "vite-plus/test";
import type { SidebarProjectCollection } from "@t3tools/contracts";

import {
  assignProjectToCollection,
  assignProjectToCollectionState,
  buildSidebarFolderTree,
  createProjectCollection,
  createProjectCollectionState,
  deleteProjectCollection,
  deleteProjectCollectionState,
  findCollectionForProject,
  LEGACY_PROJECT_COLLECTIONS_TIMESTAMP,
  mergeProjectCollectionsStates,
  moveProjectCollection,
  moveProjectCollectionState,
  moveProjectInCollection,
  moveProjectInCollectionState,
  nextProjectCollectionsTimestamp,
  normalizeProjectCollections,
  parseProjectCollectionScopeKey,
  projectCollectionScopeKey,
  type ProjectCollectionsSyncState,
  resolveProjectCollectionScope,
  updateProjectCollection,
  updateProjectCollectionState,
} from "./projectCollections.ts";

function makeCollection(
  id: string,
  name: string,
  projectKeys: readonly string[] = [],
  color?: SidebarProjectCollection["color"],
  icon?: SidebarProjectCollection["icon"],
  updatedAt?: number,
): SidebarProjectCollection {
  return {
    id,
    name,
    ...(color !== undefined ? { color } : {}),
    ...(icon !== undefined ? { icon } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
    projectKeys: [...projectKeys],
  };
}

describe("projectCollections", () => {
  it("enforces single-parent membership and deduplicates collections on normalize", () => {
    const normalized = normalizeProjectCollections([
      makeCollection("fe", "  Frontend  ", ["a", "b", "a"], "blue"),
      makeCollection("fe", "Duplicate Id", ["c"]),
      makeCollection("mob", "Mobile", ["b", "c", "  "]),
      makeCollection("empty-name", "   ", ["d"]),
    ]);

    expect(normalized).toEqual([
      makeCollection("fe", "Frontend", ["a", "b"], "blue"),
      makeCollection("mob", "Mobile", ["c"]),
    ]);
  });

  it("moves claimed projects across collections on create, update, and assign", () => {
    const initial = [
      makeCollection("fe", "Frontend", ["aura", "web"], "blue"),
      makeCollection("be", "Backend", ["api"]),
    ];

    const created = createProjectCollection(initial, {
      id: "rn",
      name: "React Native",
      color: "emerald",
      projectKeys: ["aura"],
    });
    expect(created).toEqual([
      makeCollection("fe", "Frontend", ["web"], "blue"),
      makeCollection("be", "Backend", ["api"]),
      makeCollection("rn", "React Native", ["aura"], "emerald"),
    ]);

    const updated = updateProjectCollection(created, "be", {
      name: "Platform",
      color: "violet",
      projectKeys: ["api", "web"],
    });
    expect(updated).toEqual([
      makeCollection("fe", "Frontend", [], "blue"),
      makeCollection("be", "Platform", ["api", "web"], "violet"),
      makeCollection("rn", "React Native", ["aura"], "emerald"),
    ]);

    const unassigned = assignProjectToCollection(updated, "aura", null);
    expect(findCollectionForProject(unassigned, "aura")).toBeNull();
    expect(findCollectionForProject(unassigned, "web")?.id).toBe("be");

    const reordered = moveProjectCollection(unassigned, "be", "up");
    expect(reordered.map((c) => c.id)).toEqual(["be", "fe", "rn"]);

    const deleted = deleteProjectCollection(reordered, "be");
    expect(deleted.map((c) => c.id)).toEqual(["fe", "rn"]);
    expect(findCollectionForProject(deleted, "web")).toBeNull();

    const withIcon = createProjectCollection(deleted, {
      id: "icons",
      name: "Icons",
      icon: { kind: "emoji", emoji: "🚀" },
      projectKeys: [],
    });
    expect(withIcon.at(-1)?.icon).toEqual({ kind: "emoji", emoji: "🚀" });

    const withLucideIcon = updateProjectCollection(withIcon, "icons", {
      icon: { kind: "lucide", name: "rocket", color: "orange" },
    });
    expect(withLucideIcon.at(-1)?.icon).toEqual({
      kind: "lucide",
      name: "rocket",
      color: "orange",
    });

    const clearedIcon = updateProjectCollection(withLucideIcon, "icons", {
      icon: null,
    });
    expect(clearedIcon.at(-1)?.icon).toBeUndefined();
  });

  it("resolves collection scopes cleanly and preserves empty collection scopes", () => {
    const groups = [
      { projectKey: "aura", archived: false },
      { projectKey: "web", archived: false },
      { projectKey: "old", archived: true },
      { projectKey: "api", archived: false },
    ];
    const collections = [
      makeCollection("fe", "Frontend", ["aura", "web", "old"]),
      makeCollection("empty", "Empty", []),
    ];

    const feScope = resolveProjectCollectionScope({
      groups,
      collections,
      persistedScopeKeys: [projectCollectionScopeKey("fe")],
      resolveProjectKeys: (keys) => keys,
    });
    expect(feScope.activeCollection?.id).toBe("fe");
    expect(feScope.hasActiveScope).toBe(true);
    expect(feScope.isFilteredToIndividualProjects).toBe(false);
    expect(feScope.scopedProjectGroups.map((g) => g.projectKey)).toEqual(["aura", "web"]);

    const emptyScope = resolveProjectCollectionScope({
      groups,
      collections,
      persistedScopeKeys: [projectCollectionScopeKey("empty")],
      resolveProjectKeys: (keys) => keys,
    });
    expect(emptyScope.activeCollection?.id).toBe("empty");
    expect(emptyScope.hasActiveScope).toBe(true);
    expect(emptyScope.scopedProjectGroups).toEqual([]);

    const missingScope = resolveProjectCollectionScope({
      groups,
      collections,
      persistedScopeKeys: [projectCollectionScopeKey("deleted")],
      resolveProjectKeys: (keys) => keys,
    });
    expect(missingScope.activeCollection).toBeNull();
    expect(missingScope.hasActiveScope).toBe(false);
    expect(missingScope.scopeKeys).toEqual([]);

    const directScope = resolveProjectCollectionScope({
      groups,
      collections,
      persistedScopeKeys: ["api"],
      resolveProjectKeys: (keys) => keys,
    });
    expect(directScope.activeCollection).toBeNull();
    expect(directScope.isFilteredToIndividualProjects).toBe(true);
    expect(directScope.scopedProjectGroups.map((g) => g.projectKey)).toEqual(["api"]);
    expect(parseProjectCollectionScopeKey(projectCollectionScopeKey("fe"))).toBe("fe");
    expect(parseProjectCollectionScopeKey("api")).toBeNull();
  });

  it("builds flat folders when unconfigured or individually filtered, and nested tree with collections", () => {
    const auraFolder = { group: { projectKey: "aura", archived: false } };
    const apiFolder = { group: { projectKey: "api", archived: false } };
    const webFolder = { group: { projectKey: "web", archived: false } };
    const folders = [auraFolder, apiFolder, webFolder];

    const flat = buildSidebarFolderTree({
      collections: [],
      folders,
      activeCollectionId: null,
      isFilteredToIndividualProjects: false,
    });
    expect(flat.every((node) => node.kind === "project")).toBe(true);

    const feCollection = makeCollection("fe", "Frontend", ["aura", "web"]);
    const emptyCollection = makeCollection("empty", "Planned", []);
    const collections = [feCollection, emptyCollection];

    const tree = buildSidebarFolderTree({
      collections,
      folders,
      activeCollectionId: null,
      isFilteredToIndividualProjects: false,
    });
    expect(tree).toEqual([
      {
        kind: "collection",
        collection: feCollection,
        folders: [auraFolder, webFolder],
      },
      {
        kind: "collection",
        collection: emptyCollection,
        folders: [],
      },
      {
        kind: "project",
        folder: apiFolder,
      },
    ]);

    const scopedToCollection = buildSidebarFolderTree({
      collections,
      folders: [auraFolder, webFolder],
      activeCollectionId: "fe",
      isFilteredToIndividualProjects: false,
    });
    expect(scopedToCollection).toEqual([
      {
        kind: "collection",
        collection: feCollection,
        folders: [auraFolder, webFolder],
      },
    ]);

    const scopedToSingleProject = buildSidebarFolderTree({
      collections,
      folders: [auraFolder],
      activeCollectionId: null,
      isFilteredToIndividualProjects: true,
    });
    expect(scopedToSingleProject).toEqual([{ kind: "project", folder: auraFolder }]);
  });

  it("orders folders inside each collection by collection.projectKeys and reorders projects with visibleProjectKeys", () => {
    const auraFolder = { group: { projectKey: "aura", archived: false } };
    const webFolder = { group: { projectKey: "web", archived: false } };
    const docsFolder = { group: { projectKey: "docs", archived: false } };
    // Folder list arrives in [aura, docs, web], while manual collection order is [web, offline, aura, docs].
    const initial = [makeCollection("fe", "Frontend", ["web", "offline", "aura", "docs"])];

    const initialTree = buildSidebarFolderTree({
      collections: initial,
      folders: [auraFolder, docsFolder, webFolder],
      activeCollectionId: null,
      isFilteredToIndividualProjects: false,
    });
    expect(initialTree).toEqual([
      {
        kind: "collection",
        collection: initial[0]!,
        folders: [webFolder, auraFolder, docsFolder],
      },
    ]);

    const scopedTree = buildSidebarFolderTree({
      collections: initial,
      folders: [auraFolder, docsFolder, webFolder],
      activeCollectionId: "fe",
      isFilteredToIndividualProjects: false,
    });
    expect(scopedTree[0]).toEqual({
      kind: "collection",
      collection: initial[0]!,
      folders: [webFolder, auraFolder, docsFolder],
    });

    // Moving "aura" up while ignoring "offline" swaps past "offline" directly before "web".
    const movedUp = moveProjectInCollection(initial, "fe", "aura", "up", ["web", "aura", "docs"]);
    expect(movedUp[0]?.projectKeys).toEqual(["aura", "web", "offline", "docs"]);
    expect(
      moveProjectInCollection(movedUp, "fe", "aura", "up", ["aura", "web", "docs"])[0]?.projectKeys,
    ).toEqual(["aura", "web", "offline", "docs"]);

    const movedDown = moveProjectInCollection(movedUp, "fe", "aura", "down", [
      "aura",
      "web",
      "docs",
    ]);
    expect(movedDown[0]?.projectKeys).toEqual(["web", "aura", "offline", "docs"]);

    // Without visibleProjectKeys, adjacency operates on raw projectKeys.
    const rawMoved = moveProjectInCollection(initial, "fe", "aura", "up");
    expect(rawMoved[0]?.projectKeys).toEqual(["web", "aura", "offline", "docs"]);
  });

  it("inserts relative to a stable sibling without claiming offline or unrelated projects", () => {
    const state: ProjectCollectionsSyncState = {
      collections: [
        makeCollection("fe", "Frontend", ["web", "offline", "aura", "docs"], "blue", undefined, 10),
        makeCollection("be", "Backend", ["api"], "green", undefined, 10),
        makeCollection("empty", "Empty", [], "red", undefined, 10),
      ],
      updatedAt: 10,
      deletedAt: { removed: 5 },
    };
    const reordered = moveProjectCollectionState(
      state,
      "fe",
      { targetId: "empty", edge: "after" },
      20,
    );
    expect(reordered.collections.map((c) => [c.id, c.updatedAt])).toEqual([
      ["be", 10],
      ["empty", 10],
      ["fe", 10],
    ]);
    const moved = moveProjectInCollectionState(
      reordered,
      "fe",
      "docs",
      { targetId: "web", edge: "before" },
      30,
    );
    expect(moved.collections[2]).toMatchObject({
      projectKeys: ["docs", "web", "offline", "aura"],
      updatedAt: 30,
    });
    expect(moved.collections[0]).toEqual(state.collections[1]);
    expect(moved.deletedAt).toEqual(state.deletedAt);
    expect(mergeProjectCollectionsStates([state, moved])).toEqual(moved);
    for (const targetId of ["api", "missing", "docs", "web"]) {
      expect(
        moveProjectInCollectionState(moved, "fe", "docs", { targetId, edge: "before" }, 40),
      ).toEqual(moved);
    }
    expect(
      moveProjectCollectionState(moved, "be", { targetId: "removed", edge: "after" }, 40),
    ).toEqual(moved);
  });

  it("merges multi-device collection states symmetrically with tombstones, same-name consolidation, and ownership LWW", () => {
    const emptyState: ProjectCollectionsSyncState = {
      collections: [],
      updatedAt: 0,
      deletedAt: {},
    };

    // 1. Legacy upgrade + fresh device pull: legacy data wins over empty state.
    const legacyState: ProjectCollectionsSyncState = {
      collections: [makeCollection("fe", "Frontend", ["web", "aura"], "blue")],
      updatedAt: 0,
      deletedAt: {},
    };
    const syncedLegacy = mergeProjectCollectionsStates([emptyState, legacyState]);
    expect(syncedLegacy.updatedAt).toBe(LEGACY_PROJECT_COLLECTIONS_TIMESTAMP);
    expect(syncedLegacy.collections).toEqual([
      makeCollection("fe", "Frontend", ["web", "aura"], "blue", undefined, 1),
    ]);

    // 2. Concurrent edits to distinct collections across two devices preserve both.
    const baseState: ProjectCollectionsSyncState = {
      collections: [
        makeCollection("fe", "Frontend", ["web"], "blue", undefined, 100),
        makeCollection("be", "Backend", ["api"], "emerald", undefined, 100),
      ],
      updatedAt: 100,
      deletedAt: {},
    };
    const devA = updateProjectCollectionState(
      baseState,
      "fe",
      { projectKeys: ["web", "aura"] },
      200,
    );
    const devB = updateProjectCollectionState(
      baseState,
      "be",
      { name: "Services", icon: { kind: "lucide", name: "server", color: "orange" } },
      250,
    );
    const mergedAB = mergeProjectCollectionsStates([devA, devB]);
    const mergedBA = mergeProjectCollectionsStates([devB, devA]);
    expect(mergedAB).toEqual(mergedBA);
    expect(mergedAB.collections.map((c) => c.id)).toEqual(["fe", "be"]);
    expect(mergedAB.collections.find((c) => c.id === "fe")?.projectKeys).toEqual(["web", "aura"]);
    expect(mergedAB.collections.find((c) => c.id === "be")?.name).toBe("Services");
    expect(mergedAB.collections.find((c) => c.id === "be")?.icon).toEqual({
      kind: "lucide",
      name: "server",
      color: "orange",
    });

    // Reordering collections on the newer replica sets the merged list order while still keeping content LWW.
    const devBReordered = moveProjectCollectionState(devB, "be", "up", 260);
    expect(
      mergeProjectCollectionsStates([devA, devBReordered]).collections.map((c) => c.id),
    ).toEqual(["be", "fe"]);

    // 3. Deletion tombstone prevents resurrection by stale replicas.
    const devADeleted = deleteProjectCollectionState(devA, "fe", 300);
    const afterDelete = mergeProjectCollectionsStates([devADeleted, devB]);
    expect(afterDelete.collections.map((c) => c.id)).toEqual(["be"]);
    expect(afterDelete.deletedAt).toEqual({ fe: 300 });

    // 4. Independent same-name collections on different devices consolidate symmetrically.
    const macA = createProjectCollectionState(
      emptyState,
      { id: "a-1", name: "米家插件", projectKeys: ["s800"] },
      100,
    );
    const macB = createProjectCollectionState(
      emptyState,
      {
        id: "b-1",
        name: "米家插件",
        icon: { kind: "emoji", emoji: "🚀" },
        projectKeys: ["s400", "sdk"],
      },
      200,
    );
    const consolidatedAB = mergeProjectCollectionsStates([macA, macB]);
    const consolidatedBA = mergeProjectCollectionsStates([macB, macA]);
    expect(consolidatedAB).toEqual(consolidatedBA);
    expect(consolidatedAB.collections).toEqual([
      makeCollection(
        "b-1",
        "米家插件",
        ["s400", "sdk", "s800"],
        undefined,
        { kind: "emoji", emoji: "🚀" },
        200,
      ),
    ]);
    expect(consolidatedAB.deletedAt).toEqual({ "a-1": 200 });

    // 5. Deliberate same-name collections co-occurring on one device are NOT merged.
    const twoSameNameOnOne = createProjectCollectionState(
      macA,
      { id: "a-2", name: "米家插件", projectKeys: ["other"] },
      150,
    );
    const keptSeparate = mergeProjectCollectionsStates([twoSameNameOnOne, macB]);
    expect(keptSeparate.collections).toHaveLength(3);

    // 6. Conflicting project assignment across devices: most recently updated collection wins.
    const movedOut = assignProjectToCollectionState(devA, "aura", "be", 400);
    const conflictingWinner = mergeProjectCollectionsStates([devA, movedOut]);
    expect(findCollectionForProject(conflictingWinner.collections, "aura")?.id).toBe("be");

    // 7. Reordering inside a collection and across collections bumps state timestamps monotonically.
    const reorderedCols = moveProjectCollectionState(movedOut, "be", "up", 450);
    const reorderedProjects = moveProjectInCollectionState(reorderedCols, "be", "aura", "up", 500);
    expect(reorderedProjects.collections[0]?.id).toBe("be");
    expect(reorderedProjects.collections[0]?.projectKeys).toEqual(["aura", "api"]);
    expect(nextProjectCollectionsTimestamp(500, 100)).toBe(501);
  });
});
