import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { toProjectFolderGroups } from "@t3tools/client-runtime/state/home-project-scopes";
import { projectCollectionExpansionKey } from "@t3tools/client-runtime/state/project-collections";
import { describe, expect, it } from "vite-plus/test";

import { buildHomeProjectScopes } from "./homeThreadList";
import { makeThreadShellFixture } from "../../test-fixtures";
import { buildThreadListV2Items } from "../threads/threadListV2";

function makeProject(
  input: Partial<EnvironmentProject> & Pick<EnvironmentProject, "environmentId" | "id" | "title">,
): EnvironmentProject {
  return {
    workspaceRoot: `/workspaces/${input.id}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
    ...input,
  };
}

function makeThread(
  input: Partial<EnvironmentThreadShell> &
    Pick<EnvironmentThreadShell, "environmentId" | "id" | "projectId" | "title">,
): EnvironmentThreadShell {
  return makeThreadShellFixture({
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
    archivedAt: null,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    ...input,
  });
}

describe("home project scopes", () => {
  it("filters threads across both scratch hosts while retaining the selected environment boundary", () => {
    const localEnvironmentId = EnvironmentId.make("local");
    const remoteEnvironmentId = EnvironmentId.make("remote");
    const projects = [
      makeProject({
        environmentId: localEnvironmentId,
        id: ProjectId.make("scratch-local"),
        title: "No project",
        workspaceRoot: "/local/scratch",
        isScratch: true,
      }),
      makeProject({
        environmentId: remoteEnvironmentId,
        id: ProjectId.make("scratch-remote"),
        title: "No project",
        workspaceRoot: "/remote/scratch",
        isScratch: true,
      }),
      makeProject({
        environmentId: remoteEnvironmentId,
        id: ProjectId.make("ordinary"),
        title: "No project",
      }),
    ];
    const threads = projects.map((project) =>
      makeThread({
        environmentId: project.environmentId,
        projectId: project.id,
        id: ThreadId.make(`thread-${project.id}`),
        title: project.id,
      }),
    );
    const scopes = buildHomeProjectScopes({
      projects,
      environmentId: null,
      projectGroupingMode: "separate",
    });
    expect(scopes).toHaveLength(2);
    const scratchScope = scopes.find((scope) => scope.representative.isScratch)!;
    const filtered = buildThreadListV2Items({
      threads,
      environmentId: null,
      projectRefs: scratchScope.projectRefs,
      searchQuery: "",
      now: "2026-06-01T00:00:00.000Z",
    });
    expect(filtered.items.map((item) => item.thread.id).sort()).toEqual(
      threads
        .slice(0, 2)
        .map((thread) => thread.id)
        .sort(),
    );
    const remoteScopes = buildHomeProjectScopes({
      projects,
      environmentId: remoteEnvironmentId,
      projectGroupingMode: "separate",
    });
    const remoteScratch = remoteScopes.find((scope) => scope.representative.isScratch)!;
    expect(remoteScratch.key).toBe(scratchScope.key);
    expect(remoteScratch.projectRefs).toEqual([
      { environmentId: remoteEnvironmentId, projectId: projects[1]!.id },
    ]);
    expect(
      buildThreadListV2Items({
        threads,
        environmentId: remoteEnvironmentId,
        projectRefs: remoteScratch.projectRefs,
        searchQuery: "",
        now: "2026-06-01T00:00:00.000Z",
      }).items.map((item) => item.thread.id),
    ).toEqual([threads[1]!.id]);
  });

  it("does not merge unrelated repositories that share a title", () => {
    const environmentId = EnvironmentId.make("environment-1");
    const projects = ["one", "two"].map((name) =>
      makeProject({
        environmentId,
        id: ProjectId.make(`project-${name}`),
        title: "app",
        repositoryIdentity: {
          canonicalKey: `github.com/example/${name}`,
          locator: {
            source: "git-remote" as const,
            remoteName: "origin",
            remoteUrl: `git@github.com:example/${name}.git`,
          },
        },
      }),
    );

    expect(
      buildHomeProjectScopes({
        projects,
        environmentId: null,
        projectGroupingMode: "repository",
      }),
    ).toHaveLength(2);
  });

  it("keeps desktop collection order, supports checkout aliases and expands only member projects", () => {
    const environmentId = EnvironmentId.make("local");
    const projects = ["alpha", "beta", "other"].map((title) =>
      makeProject({
        environmentId,
        id: ProjectId.make(title),
        title,
        repositoryIdentity: {
          canonicalKey: `github.com/example/${title}`,
          locator: {
            source: "git-remote" as const,
            remoteName: "origin",
            remoteUrl: `git@github.com:example/${title}.git`,
          },
        },
      }),
    );
    const scopes = buildHomeProjectScopes({
      projects,
      environmentId: null,
      projectGroupingMode: "repository",
    });
    const [alpha, beta, other] = scopes;
    const selected = projectCollectionExpansionKey("frontend");
    const empty = projectCollectionExpansionKey("empty");
    const collections = [
      { id: "frontend", name: "Frontend", projectKeys: ["local:/workspaces/beta", alpha!.key] },
      { id: "empty", name: "Empty", projectKeys: ["unknown"] },
    ];
    const thread = makeThread({
      environmentId,
      projectId: other!.representative.id,
      id: ThreadId.make("other-thread"),
      title: "Outside the collection",
    });
    const layout = (collapsedKeys: ReadonlySet<string>) =>
      buildThreadListV2Items({
        threads: [thread],
        environmentId: null,
        projectRefs: null,
        searchQuery: "",
        now: "2026-06-02T00:00:00.000Z",
        projectFolders: {
          groups: toProjectFolderGroups(scopes, false, collections, collapsedKeys),
          collapsedKeys,
          showAllKeys: new Set(),
        },
      });

    const expanded = layout(new Set());
    expect(expanded.projectFolders?.map((folder) => folder.key)).toEqual([
      selected,
      beta!.key,
      alpha!.key,
      empty,
      other!.key,
    ]);
    expect(expanded.projectFolders?.[0]?.collection).toEqual(collections[0]);
    expect(expanded.projectFolders?.[1]?.inCollection).toBe(true);
    expect(layout(new Set([selected])).projectFolders?.map((folder) => folder.key)).toEqual([
      selected,
      empty,
      other!.key,
    ]);
    expect(toProjectFolderGroups([beta!], true, collections).map((group) => group.key)).toEqual([
      beta!.key,
    ]);
  });
});
