import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentThreadShell } from "./shell.ts";
import { previewThreads } from "../threadRowPreviewThreads.ts";
// Import through the same entry as the apps so threadList.ts initializes before threadListLayout.ts.
import {
  buildThreadListItems,
  buildThreadListRowItems,
  changeThreadSwipe,
  DEFAULT_THREAD_SWIPES,
  partitionThreadList,
  PROJECT_FOLDER_PREVIEW_COUNT,
  resolveThreadSwipeButtons,
  threadTitleActions,
} from "./threadList.ts";

const NOW = "2026-06-02T00:00:00.000Z";
const [pinned, active, working, settledOpen, settledOther] = previewThreads({
  environmentId: EnvironmentId.make("environment-1"),
  providerInstanceId: ProviderInstanceId.make("codex"),
  now: Date.parse(NOW),
  random: null,
}).map((sample) => ({ ...sample.thread, pinnedAt: null, settledOverride: null }));

it("offers the matching pin action in the title menu only for eligible threads", () => {
  const thread = active!;
  expect(threadTitleActions(thread, NOW)?.pin).toBe("pinThread");
  expect(threadTitleActions({ ...thread, pinnedAt: NOW }, NOW)?.pin).toBe("unpinThread");
  expect(threadTitleActions({ ...thread, archivedAt: NOW }, NOW)).toBeNull();
});

it("keeps flat project-folder rows in send order when threads share a hidden group", () => {
  const group = { id: "group-a", name: "Alpha" };
  const at = (minute: number) => `2026-06-01T00:0${minute}:00.000Z`;
  const thread = (id: string, sentAt: string, inGroup: boolean) => ({
    ...active!,
    id: ThreadId.make(id),
    createdAt: at(0),
    latestUserAuthoredMessageAt: sentAt,
    group: inGroup ? group : null,
  });
  const { activeThreads } = partitionThreadList({
    threads: [
      thread("older-grouped", at(1), true),
      thread("latest", at(3), false),
      thread("middle-grouped", at(2), true),
    ],
    now: NOW,
    sortActiveBySend: true,
    isWorking: () => false,
  });
  expect(activeThreads.map((row) => row.id)).toEqual(["latest", "middle-grouped", "older-grouped"]);
});

it("swaps Snooze into full swipe without promoting the second button when snooze is gated", () => {
  const swipes = changeThreadSwipe(DEFAULT_THREAD_SWIPES, "full", "snooze");
  expect(swipes).toEqual({ full: "snooze", secondary: "settle" });
  const defaults = { primary: "settle", secondary: "snooze" } as const;
  expect(resolveThreadSwipeButtons(defaults, swipes, active!, true, true)).toEqual({
    primary: "snooze",
    secondary: "settle",
  });
  const copy = changeThreadSwipe(swipes, "secondary", "copy-thread");
  const gated = { primary: "settle", secondary: null } as const;
  expect(resolveThreadSwipeButtons(gated, copy, active!, true, true)).toEqual({
    primary: null,
    secondary: "copy-thread",
  });
  expect(resolveThreadSwipeButtons(gated, copy, active!, false, true)).toEqual({
    primary: null,
    secondary: null,
  });
  const wake = { primary: "unsnooze", secondary: null } as const;
  expect(resolveThreadSwipeButtons(wake, swipes, active!, true, true)).toEqual(wake);
});

describe("buildThreadListItems", () => {
  it("starts each shelf where its rows begin and keeps the open thread under a collapsed one", () => {
    const threads = [
      { ...settledOther!, settledOverride: "settled" as const },
      working!,
      active!,
      { ...settledOpen!, settledOverride: "settled" as const },
      { ...pinned!, pinnedAt: "2026-06-01T00:00:00.000Z" },
    ];
    const layout = buildThreadListItems({
      threads,
      environmentId: null,
      searchQuery: "",
      now: NOW,
      workingShelfEnabled: true,
      isWorking: (thread) => thread.id === working!.id,
      workingShelfExpanded: true,
      settledShelfExpanded: false,
      selectedThreadKey: `${settledOpen!.environmentId}:${settledOpen!.id}`,
    });

    expect(layout.items.map((item) => [item.thread.id, item.variant, item.pinned])).toEqual([
      [pinned!.id, "card", true],
      [active!.id, "card", false],
      [working!.id, "card", false],
      [settledOpen!.id, "slim", false],
    ]);
    expect(layout).toMatchObject({
      workingCount: 1,
      workingShelfHeaderIndex: 2,
      snoozedShelfHeaderIndex: null,
      settledCount: 2,
      settledShelfHeaderIndex: 3,
    });

    const rows = buildThreadListRowItems({
      ...layout,
      pendingTasks: [],
      workingShelfExpanded: true,
      settledShelfExpanded: false,
    });
    expect(rows.map((row) => (row.type === "list-thread" ? row.item.thread.id : row.type))).toEqual(
      [
        pinned!.id,
        active!.id,
        "list-working-shelf",
        working!.id,
        "list-settled-shelf",
        settledOpen!.id,
      ],
    );
  });

  it("lays out collapsible group headings and shares snooze wake labels", () => {
    const groupA = { id: "group-a", name: "Alpha" };
    const groupB = { id: "group-b", name: "Beta" };
    const wakeAt = "2026-06-03T09:00:00.000Z";
    const threads = [
      { ...active!, group: groupA, pullRequests: working!.pullRequests },
      {
        ...working!,
        group: groupA,
        pullRequests: [...working!.pullRequests, ...pinned!.pullRequests],
      },
      { ...pinned!, pinnedAt: null, group: null },
      {
        ...settledOther!,
        id: settledOpen!.id,
        snoozedUntil: wakeAt,
        group: groupB,
      },
      {
        ...settledOther!,
        snoozedUntil: wakeAt,
        group: groupB,
      },
    ];
    const selectedKey = `${settledOpen!.environmentId}:${settledOpen!.id}`;
    const layout = buildThreadListItems({
      threads,
      environmentId: null,
      searchQuery: "",
      now: NOW,
      snoozedShelfExpanded: true,
      selectedThreadKey: selectedKey,
      toggledGroupKeys: new Set([groupA.id]),
    });

    const rows = buildThreadListRowItems({
      ...layout,
      pendingTasks: [],
      snoozedShelfExpanded: true,
      snoozeLabelNow: NOW,
    });

    expect(rows[0]).toMatchObject({ heading: { pullRequestCount: 2 } });
    // Active groupA is toggled collapsed (no selected thread -> 0 rows under its heading).
    // Snoozed groupB starts collapsed, keeping only the selected thread with groupEnd/groupActive.
    expect(
      rows.map((row) =>
        row.type === "list-group"
          ? `group:${row.heading.section}:${row.heading.group.id}:${row.heading.collapsed}:${row.sharedWakeLabelText !== undefined}`
          : row.type === "list-thread"
            ? `${row.item.thread.id}:end=${row.item.groupEnd === true}:active=${row.item.groupActive === true}:wake=${row.snoozeWakeLabelText !== undefined}:div=${row.showTrailingDivider}`
            : row.type,
      ),
    ).toEqual([
      "group:active:group-a:true:false",
      `${pinned!.id}:end=false:active=false:wake=false:div=false`,
      "list-snoozed-shelf",
      "group:snoozed:group-b:true:true",
      `${settledOpen!.id}:end=true:active=true:wake=false:div=false`,
    ]);
  });

  it("keeps pinned threads at the top of their own project folder and falls back when unmatched", () => {
    const env = EnvironmentId.make("environment-1");
    const projectA = ProjectId.make("project-a");
    const projectB = ProjectId.make("project-b");
    const unmatchedProject = ProjectId.make("project-unmatched");
    const makeSample = (
      id: string,
      overrides: Partial<EnvironmentThreadShell> = {},
    ): EnvironmentThreadShell => ({
      ...(active! as EnvironmentThreadShell),
      id: ThreadId.make(id),
      title: id,
      environmentId: env,
      projectId: projectA,
      pinnedAt: null,
      pinOrderKey: null,
      group: null,
      settledOverride: null,
      ...overrides,
    });

    const unmatchedPinned = makeSample("unmatched-pin", {
      projectId: unmatchedProject,
      pinnedAt: "2026-06-01T00:00:00.000Z",
      pinOrderKey: "a0",
    });
    const pinnedSecond = makeSample("a-pin-2", {
      projectId: projectA,
      pinnedAt: "2026-06-01T00:00:00.000Z",
      pinOrderKey: "a2",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:00.000Z",
    });
    const pinnedFirst = makeSample("a-pin-1", {
      projectId: projectA,
      pinnedAt: "2026-06-01T00:00:00.000Z",
      pinOrderKey: "a1",
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:00.000Z",
    });
    const newerActiveA = makeSample("a-active-newer", {
      projectId: projectA,
      createdAt: "2026-06-01T12:00:00.000Z",
      updatedAt: "2026-06-01T12:00:00.000Z",
    });
    const activeB = makeSample("b-active", {
      projectId: projectB,
      createdAt: "2026-06-01T11:00:00.000Z",
      updatedAt: "2026-06-01T11:00:00.000Z",
    });

    const layout = buildThreadListItems({
      threads: [newerActiveA, pinnedSecond, activeB, unmatchedPinned, pinnedFirst],
      environmentId: null,
      searchQuery: "",
      now: NOW,
      projectFolders: {
        groups: [
          { key: "folder-a", memberProjectRefs: [{ environmentId: env, projectId: projectA }] },
          { key: "folder-b", memberProjectRefs: [{ environmentId: env, projectId: projectB }] },
        ],
        collapsedKeys: new Set(),
        showAllKeys: new Set(),
      },
    });

    expect(layout.items.map((item) => [item.thread.id, item.variant, item.pinned])).toEqual([
      ["unmatched-pin", "card", true],
      ["a-pin-1", "folder", true],
      ["a-pin-2", "folder", true],
      ["a-active-newer", "folder", false],
      ["b-active", "folder", false],
    ]);
    expect(layout.projectFolders).toEqual([
      {
        key: "folder-a",
        collapsed: false,
        startIndex: 1,
        rowCount: 3,
        hiddenCount: 0,
        dot: null,
        canShowLess: false,
      },
      {
        key: "folder-b",
        collapsed: false,
        startIndex: 4,
        rowCount: 1,
        hiddenCount: 0,
        dot: null,
        canShowLess: false,
      },
    ]);

    const rows = buildThreadListRowItems({
      ...layout,
      pendingTasks: [],
    });
    expect(
      rows.map((row) =>
        row.type === "list-project-folder"
          ? row.key
          : row.type === "list-thread"
            ? row.item.thread.id
            : row.type,
      ),
    ).toEqual([
      "unmatched-pin",
      "list-project-folder:folder-a",
      "a-pin-1",
      "a-pin-2",
      "a-active-newer",
      "list-project-folder:folder-b",
      "b-active",
    ]);
  });

  it("keeps more than the default folder preview count visible when all of them are pinned", () => {
    const env = EnvironmentId.make("environment-1");
    const projectA = ProjectId.make("project-a");
    const pinnedCount = PROJECT_FOLDER_PREVIEW_COUNT + 1;
    const base: EnvironmentThreadShell = active!;
    const pinnedThreads: EnvironmentThreadShell[] = Array.from(
      { length: pinnedCount },
      (_, index) => ({
        ...base,
        id: ThreadId.make(`pin-${index}`),
        title: `Pin ${index}`,
        environmentId: env,
        projectId: projectA,
        pinnedAt: "2026-06-01T00:00:00.000Z",
        pinOrderKey: `a${index}`,
        group: null,
        settledOverride: null,
      }),
    );
    const unpinnedThreads: EnvironmentThreadShell[] = [0, 1].map((index) => ({
      ...base,
      id: ThreadId.make(`active-${index}`),
      title: `Active ${index}`,
      environmentId: env,
      projectId: projectA,
      pinnedAt: null,
      pinOrderKey: null,
      group: null,
      settledOverride: null,
    }));

    const layout = buildThreadListItems({
      threads: [...unpinnedThreads, ...pinnedThreads],
      environmentId: null,
      searchQuery: "",
      now: NOW,
      projectFolders: {
        groups: [
          { key: "folder-a", memberProjectRefs: [{ environmentId: env, projectId: projectA }] },
        ],
        collapsedKeys: new Set(),
        showAllKeys: new Set(),
      },
    });

    expect(layout.projectFolders).toEqual([
      expect.objectContaining({
        key: "folder-a",
        collapsed: false,
        startIndex: 0,
        rowCount: pinnedCount,
        hiddenCount: unpinnedThreads.length,
        canShowLess: false,
      }),
    ]);
    expect(layout.items.every((item) => item.pinned && item.variant === "folder")).toBe(true);
  });

  it("does not pull unpinned group members into pinnedThreads when sortActiveBySend is enabled", () => {
    const group = { id: "shared-group", name: "Shared Group" };
    const base: EnvironmentThreadShell = active!;
    const pinnedMember: EnvironmentThreadShell = {
      ...base,
      id: ThreadId.make("group-pinned"),
      pinnedAt: "2026-06-01T00:00:00.000Z",
      pinOrderKey: "a1",
      group,
      settledOverride: null,
    };
    const unpinnedMember: EnvironmentThreadShell = {
      ...base,
      id: ThreadId.make("group-unpinned"),
      pinnedAt: null,
      pinOrderKey: null,
      group,
      settledOverride: null,
    };

    const result = partitionThreadList({
      threads: [unpinnedMember, pinnedMember],
      now: NOW,
      sortActiveBySend: true,
    });

    expect(result.pinnedThreads.map((thread) => thread.id)).toEqual(["group-pinned"]);
    expect(result.activeThreads.map((thread) => thread.id)).toEqual(["group-unpinned"]);
  });
});
