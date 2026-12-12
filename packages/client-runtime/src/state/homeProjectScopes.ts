import type {
  EnvironmentId,
  ProjectId,
  ScopedProjectRef,
  ServerConfig,
  SidebarProjectGroupingMode,
  SidebarProjectSortOrder,
} from "@t3tools/contracts";
import * as Arr from "effect/Array";
import * as Order from "effect/Order";
import { mFallback, type M } from "gt-i18n";

import type { EnvironmentProject, EnvironmentThreadShell } from "./models.ts";
import {
  buildSidebarFolderTree,
  mergeProjectCollectionsStates,
  projectCollectionExpansionKey,
} from "./projectCollections.ts";
import {
  buildProjectGroups,
  deriveLogicalProjectKeyFromSettings,
  memberIconFallbacks,
  pickableProjectGroups,
  resolveScratchProjectScopeKey,
} from "./projectGrouping.ts";
import type { ThreadListV2ProjectFolders } from "./threadListV2.ts";
import { getThreadSortTimestamp, toSortableTimestamp } from "./threadSort.ts";

/** The project choices of a mobile thread list's filter: one per project group. */
export type HomeProjectSortOrder = Exclude<SidebarProjectSortOrder, "manual">;

export interface HomeProjectScope {
  readonly key: string;
  readonly title: string;
  readonly representative: EnvironmentProject;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly projectRefs: ReadonlyArray<ScopedProjectRef>;
  readonly pinned: boolean;
  readonly archived: boolean;
}

const projectKey = (environmentId: EnvironmentId, projectId: ProjectId) =>
  `${environmentId}:${projectId}`;

function getProjectSortTimestamp(
  project: EnvironmentProject,
  sortOrder: HomeProjectSortOrder,
): number {
  return sortOrder === "created_at"
    ? (toSortableTimestamp(project.createdAt) ?? Number.NEGATIVE_INFINITY)
    : (toSortableTimestamp(project.updatedAt) ??
        toSortableTimestamp(project.createdAt) ??
        Number.NEGATIVE_INFINITY);
}

export function buildHomeProjectScopes(
  input: {
    readonly projects: ReadonlyArray<EnvironmentProject>;
    readonly environmentId: EnvironmentId | null;
    readonly projectGroupingMode: SidebarProjectGroupingMode;
  },
  resolve: M = mFallback,
): ReadonlyArray<HomeProjectScope> {
  const projects = input.projects.filter(
    (project) => input.environmentId === null || project.environmentId === input.environmentId,
  );
  return buildProjectGroups(
    {
      projects,
      groupScratchProjects: true,
      settings: {
        sidebarProjectGroupingMode: input.projectGroupingMode,
        sidebarProjectGroupingOverrides: {},
      },
    },
    resolve,
  ).map((group) => {
    return {
      key: group.key,
      title: group.label,
      representative: group.representative,
      projects: group.members.map((member) => member.project),
      projectRefs: group.memberProjectRefs,
      pinned: group.pinned,
      archived: group.archived,
    };
  });
}

/** For each checkout, the projects in its group whose icons its rows try when it has none. */
export function homeProjectIconFallbacksByKey(scopes: ReadonlyArray<HomeProjectScope>) {
  return new Map(
    scopes.flatMap((scope) =>
      scope.projects.flatMap((project) => {
        const fallbacks = memberIconFallbacks(scope.projects, scope.representative, project);
        return fallbacks.length > 0
          ? [[projectKey(project.environmentId, project.id), fallbacks] as const]
          : [];
      }),
    ),
  );
}

/** The scope the thread list's project filter shows; an archived or unknown key shows all projects. */
export function resolveHomeProjectFilterScope(
  scopes: ReadonlyArray<HomeProjectScope>,
  projects: ReadonlyArray<EnvironmentProject>,
  options: {
    readonly selectedProjectKey: string | null;
    readonly projectGroupingMode: SidebarProjectGroupingMode;
  },
): HomeProjectScope | null {
  // A legacy per-environment scratch key resolves here; the stored value is only
  // rewritten when the user picks a filter.
  const key = resolveScratchProjectScopeKey(options.selectedProjectKey, projects, {
    sidebarProjectGroupingMode: options.projectGroupingMode,
    sidebarProjectGroupingOverrides: {},
  });
  return pickableProjectGroups(scopes).find((scope) => scope.key === key) ?? null;
}

export function findHomeProjectScope(
  scopes: ReadonlyArray<HomeProjectScope>,
  key: string | null,
): HomeProjectScope | null {
  if (key === null) {
    return null;
  }
  return (
    scopes.find((scope) => scope.key === key) ??
    scopes.find((scope) =>
      scope.projectRefs.some(
        (projectRef) => projectKey(projectRef.environmentId, projectRef.projectId) === key,
      ),
    ) ??
    null
  );
}

export function sortHomeProjectScopes(input: {
  readonly scopes: ReadonlyArray<HomeProjectScope>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly pendingTasks: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
    readonly createdAt: string;
  }>;
  readonly projectSortOrder: HomeProjectSortOrder;
}): ReadonlyArray<HomeProjectScope> {
  const scopeKeyByProjectRef = new Map(
    input.scopes.flatMap((scope) =>
      scope.projectRefs.map(
        (projectRef) =>
          [projectKey(projectRef.environmentId, projectRef.projectId), scope.key] as const,
      ),
    ),
  );
  const latestActivityByScope = new Map<string, number>();
  const recordActivity = (scopeKey: string | undefined, timestamp: number) => {
    if (!scopeKey || !Number.isFinite(timestamp)) return;
    latestActivityByScope.set(
      scopeKey,
      Math.max(latestActivityByScope.get(scopeKey) ?? Number.NEGATIVE_INFINITY, timestamp),
    );
  };

  for (const thread of input.threads) {
    if (thread.archivedAt !== null) continue;
    recordActivity(
      scopeKeyByProjectRef.get(projectKey(thread.environmentId, thread.projectId)),
      getThreadSortTimestamp(thread, input.projectSortOrder),
    );
  }
  for (const pendingTask of input.pendingTasks) {
    recordActivity(
      scopeKeyByProjectRef.get(projectKey(pendingTask.environmentId, pendingTask.projectId)),
      Date.parse(pendingTask.createdAt),
    );
  }

  return Arr.sort(
    input.scopes,
    Order.mapInput(
      Order.Struct({
        timestamp: Order.flip(Order.Number),
        title: Order.String,
        key: Order.String,
      }),
      (scope: HomeProjectScope) => ({
        timestamp:
          latestActivityByScope.get(scope.key) ??
          Math.max(
            ...scope.projects.map((project) =>
              getProjectSortTimestamp(project, input.projectSortOrder),
            ),
          ),
        title: scope.title,
        key: scope.key,
      }),
    ),
  );
}

/** Boring-mode folder scopes in activity order with archived projects last. */
export function buildBoringProjectFolderScopes(input: {
  readonly projectScopes: ReadonlyArray<HomeProjectScope>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly filterScope: HomeProjectScope | null;
}): ReadonlyArray<HomeProjectScope> {
  if (input.filterScope !== null) return [input.filterScope];
  const sorted = sortHomeProjectScopes({
    scopes: input.projectScopes,
    threads: input.threads,
    pendingTasks: [],
    projectSortOrder: "updated_at",
  });
  return [...pickableProjectGroups(sorted), ...sorted.filter((scope) => scope.archived)];
}

/** Convert boring-mode folder scopes into `buildThreadListV2Items` folder groups. */
export function readServerProjectCollections(configs: ReadonlyMap<EnvironmentId, ServerConfig>) {
  return mergeProjectCollectionsStates(
    Array.from(configs.values(), ({ settings }) => ({
      collections: settings.sidebarProjectCollections,
      updatedAt: settings.sidebarProjectCollectionsUpdatedAt,
      deletedAt: settings.sidebarProjectCollectionsDeletedAt,
    })),
  ).collections;
}

export function toProjectFolderGroups(
  scopes: ReadonlyArray<HomeProjectScope>,
  filterActive: boolean,
  collections: ReturnType<typeof readServerProjectCollections> = [],
  collapsedKeys?: ReadonlySet<string>,
): ThreadListV2ProjectFolders["groups"] {
  const projectGroup = (scope: HomeProjectScope, inCollection = false) => ({
    key: scope.key,
    memberProjectRefs: scope.projectRefs,
    keepEmpty: filterActive || (!scope.archived && (scope.pinned || inCollection)),
    ...(inCollection ? { inCollection } : {}),
  });
  if (filterActive || collections.length === 0) return scopes.map((scope) => projectGroup(scope));

  // Collection keys come from the desktop's grouping mode, which can differ from mobile's.
  const exactScopeKeys = new Set(scopes.map((scope) => scope.key));
  const aliases = new Map<string, Set<string>>();
  for (const scope of scopes) {
    for (const project of scope.projects) {
      for (const mode of ["repository", "repository_path", "separate"] as const) {
        const key = deriveLogicalProjectKeyFromSettings(
          project,
          { sidebarProjectGroupingMode: mode, sidebarProjectGroupingOverrides: {} },
          { groupScratchProjects: true },
        );
        if (exactScopeKeys.has(key)) continue;
        const matching = aliases.get(key) ?? new Set<string>();
        matching.add(scope.key);
        aliases.set(key, matching);
      }
    }
  }
  const tree = buildSidebarFolderTree({
    collections: collections.map((collection) => ({
      ...collection,
      projectKeys: collection.projectKeys.flatMap((key) =>
        exactScopeKeys.has(key) ? [key] : [...(aliases.get(key) ?? [])],
      ),
    })),
    folders: scopes.map((scope) => ({
      group: { projectKey: scope.key, archived: scope.archived },
      scope,
    })),
    activeCollectionId: null,
    isFilteredToIndividualProjects: false,
  });
  const groups: Array<ThreadListV2ProjectFolders["groups"][number]> = [];
  for (const node of tree) {
    if (node.kind === "project") {
      groups.push(projectGroup(node.folder.scope));
      continue;
    }
    const key = projectCollectionExpansionKey(node.collection.id);
    groups.push({
      key,
      memberProjectRefs: [],
      keepEmpty: true,
      collection: collections.find((collection) => collection.id === node.collection.id)!,
    });
    if (!collapsedKeys?.has(key)) {
      groups.push(...node.folders.map(({ scope }) => projectGroup(scope, true)));
    }
  }
  return groups;
}

/** Target project for a folder's `+` button, preferring the open thread's checkout when eligible. */
export function resolveProjectFolderNewThreadProject(input: {
  readonly scope: HomeProjectScope;
  readonly preferredProjectRef?: ScopedProjectRef | null | undefined;
  readonly canOperate: (environmentId: EnvironmentId) => boolean;
}): EnvironmentProject | undefined {
  if (input.scope.archived) return undefined;
  const eligible = (project: EnvironmentProject) =>
    !project.isScratch && project.archivedAt == null && input.canOperate(project.environmentId);
  const preferred = input.preferredProjectRef;
  return (
    (preferred
      ? input.scope.projects.find(
          (project) =>
            project.environmentId === preferred.environmentId &&
            project.id === preferred.projectId &&
            eligible(project),
        )
      : undefined) ?? [input.scope.representative, ...input.scope.projects].find(eligible)
  );
}
