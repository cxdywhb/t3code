import { describe, expect, it } from "vite-plus/test";
import type { SidebarProjectCollection } from "@t3tools/contracts";

import {
  assignProjectToCollection,
  buildSidebarFolderTree,
  createProjectCollection,
  deleteProjectCollection,
  findCollectionForProject,
  moveProjectCollection,
  normalizeProjectCollections,
  parseProjectCollectionScopeKey,
  projectCollectionScopeKey,
  resolveProjectCollectionScope,
  updateProjectCollection,
} from "./projectCollections.ts";

function makeCollection(
  id: string,
  name: string,
  projectKeys: readonly string[] = [],
  color?: SidebarProjectCollection["color"],
  icon?: SidebarProjectCollection["icon"],
): SidebarProjectCollection {
  return {
    id,
    name,
    ...(color !== undefined ? { color } : {}),
    ...(icon !== undefined ? { icon } : {}),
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
});
