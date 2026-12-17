import {
  IssueAutomationConnectorId,
  IssueAutomationPlatformKind,
  IssueAutomationProfileId,
  IssueAutomationTaskId,
  ProjectId,
  ProviderInstanceId,
  WS_METHODS,
  type IssueAutomationAnalyzeIssuesInput,
  type IssueAutomationHistoryInput,
  type IssueAutomationListRemoteIssuesInput,
  type IssueAutomationSaveProfileInput,
  type IssueAutomationRemoteIssue,
  type IssueAutomationStateSnapshot,
  type IssueAutomationTask,
  type ReviewDiffPreviewInput,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { createMemoryHistory } from "@tanstack/react-router";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { AppRoot } from "~/AppRoot";
import { selectThreadDiffPanelSelection, useDiffPanelStore } from "~/diffPanelStore";
import { selectActiveRightPanel, useRightPanelStore } from "~/rightPanelStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { getRouter } from "~/router";
import {
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerRpc,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";

vi.mock("../../../../../packages/client-runtime/src/connection/driver.ts", async (original) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    original<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

async function mountWorkbench(stack: AsyncDisposableStack, threads: FakeThread[] = []) {
  appAtomRegistry.reset();
  stack.defer(() => appAtomRegistry.reset());
  const wearId = ProjectId.make("wear");
  stack.use(
    installFakeEnvironment(threads, {
      extraProjects: [{ id: wearId, title: "Wear" }],
      capabilities: { issueAutomationRepair: true, issueAutomationResolveAfterCommit: true },
      providers: [
        CLAUDE_PROVIDER,
        {
          ...CODEX_PROVIDER,
          supportsReadOnlyDiagnosis: true,
          models: CODEX_PROVIDER.models.map((model) =>
            model.slug === "gpt-5.4" ? { ...model, supportsReadOnlyDiagnosis: false } : model,
          ),
        },
      ],
    }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const connectorId = IssueAutomationConnectorId.make("zentao");
  const profileId = IssueAutomationProfileId.make("mobile-unconfirmed");
  const platform = IssueAutomationPlatformKind.make("zentao");
  const updatedAt = "2026-11-24T00:00:00.000Z";
  const scope = { id: "5", name: "Mobile app" };
  const previous = {
    id: IssueAutomationTaskId.make("attempt-1"),
    profileId,
    connectorId,
    platform,
    scopeId: scope.id,
    scopeName: scope.name,
    issueKey: "312",
    displayKey: "#312",
    issueTitle: "Pairing diagnosis",
    issueUrl: "https://zentao.example.com/bug-view-312.html",
    moduleName: null,
    severity: 2,
    priority: null,
    issueStatus: "active",
    assignee: null,
    trigger: "manual",
    actionMode: "diagnose_only",
    stage: "cancelled",
    targetProjectId: PROJECT_ID,
    referenceProjectIds: [],
    primaryThreadId: null,
    reviewThreadId: null,
    assignedModelLabel: "codex:gpt-5.4",
    worktreeBranch: null,
    diagnosisReport: null,
    reviewReport: null,
    commentSyncedAt: null,
    stateSyncedAt: null,
    remoteUpdatedMarker: null,
    lastError: null,
    steps: [],
    createdAt: "2026-11-23T00:00:00.000Z",
    updatedAt,
    completedAt: updatedAt,
  } satisfies IssueAutomationTask;
  const snapshot: IssueAutomationStateSnapshot = {
    platforms: [],
    connectors: [
      {
        id: connectorId,
        platform,
        name: "ZenTao",
        baseUrl: "https://zentao.example.com",
        mcpUrl: "https://mcp.example.com/zentao/mcp",
        writeActions: ["comment", "confirm", "resolve", "close", "activate", "create"],
        status: "connected",
        viewerName: null,
        serverVersion: null,
        statusDetail: null,
        scopes: [scope],
        updatedAt,
      },
    ],
    profiles: [
      {
        id: profileId,
        connectorId,
        name: "Unconfirmed mobile issues",
        enabled: false,
        scopeId: scope.id,
        scopeName: scope.name,
        repositories: { primaryProjectId: PROJECT_ID, linkedProjectIds: [], moduleMappings: [] },
        models: {
          primaryModel: {
            instanceId: ProviderInstanceId.make("claudeAgent"),
            model: "claude-opus-4-6",
          },
          triageModel: null,
          highSeverityModel: null,
          reviewModel: null,
          fallbackModel: null,
        },
        filter: {
          browseType: "unresolved",
          onlyUnconfirmed: true,
          assignedToAccount: null,
          maxSeverity: null,
          keyword: "Pairing",
          pollIntervalMinutes: 5,
          maxConcurrency: 1,
        },
        policy: {
          actionMode: "diagnose_only",
          autoWriteComment: false,
          baseBranch: null,
          customPromptInstructions: null,
        },
        lastPolledAt: null,
        lastPollError: null,
        updatedAt,
      },
    ],
    tasks: [
      previous,
      {
        ...previous,
        id: IssueAutomationTaskId.make("attempt-2"),
        stage: "completed",
        createdAt: updatedAt,
        diagnosisReport: "Diagnosis result",
      },
      {
        ...previous,
        id: IssueAutomationTaskId.make("web-diagnosis"),
        scopeId: "7",
        scopeName: "Storefront",
        issueKey: "313",
        displayKey: "#313",
        updatedAt: "2026-11-25T00:00:00.000Z",
        issueTitle: "Checkout diagnosis",
        stage: "failed",
      },
      {
        ...previous,
        id: IssueAutomationTaskId.make("store-search"),
        scopeId: "7",
        scopeName: "Storefront",
        issueKey: "314",
        displayKey: "#314",
        issueTitle: "Catalog search",
        stage: "paused",
      },
    ],
    activeRunCount: 0,
  };
  let current = snapshot;
  const saveRule = vi.fn((input: IssueAutomationSaveProfileInput) =>
    Effect.sync(() => {
      const saved = {
        ...snapshot.profiles[0]!,
        models: input.models,
        repositories: input.repositories,
      };
      current = { ...current, profiles: [saved] };
      updates.dispatchEvent(new CustomEvent("snapshot", { detail: current }));
      return saved;
    }),
  );
  stack.use(answerRpc(WS_METHODS.issueAutomationSaveProfile, saveRule));
  const diagnosis = snapshot.tasks[1]!;
  const repair = {
    ...diagnosis,
    id: IssueAutomationTaskId.make("attempt-3"),
    repairOfTaskId: diagnosis.id,
    actionMode: "fix_worktree_review",
    stage: "needs_human",
    createdAt: "2026-11-24T01:00:00.000Z",
    diagnosisReport: [
      "Applied and tested the repair",
      "",
      "## 禅道评论",
      "问题原因：保存记录后，列表仍显示旧数据。",
      "解决方案：保存成功后会刷新列表。",
    ].join("\n"),
    worktreeBranch: "fix/zentao-312",
    workspaceSync: {
      branch: "main",
      base: "base",
      repair: "repair",
      status: "pending",
      confirmationHead: "abc123def4567890",
      message: "Waiting for approval on main",
    },
  } satisfies IssueAutomationTask;
  const updates = new EventTarget();
  const publish = (task: IssueAutomationTask) => {
    current = { ...snapshot, tasks: [task, ...snapshot.tasks] };
    updates.dispatchEvent(new CustomEvent("snapshot", { detail: current }));
  };
  stack.use(answerRpc(WS_METHODS.issueAutomationGetState, () => Effect.sync(() => current)));
  stack.use(
    answerRpc(WS_METHODS.issueAutomationSubscribe, () =>
      Stream.fromEventListener<CustomEvent<IssueAutomationStateSnapshot>>(updates, "snapshot").pipe(
        Stream.map((event) => event.detail),
      ),
    ),
  );
  const matchingIssue: IssueAutomationRemoteIssue = {
    connectorId,
    platform,
    scopeId: scope.id,
    scopeName: scope.name,
    key: "312",
    displayKey: "#312",
    title: "Pairing screen stays blank",
    url: "https://zentao.example.com/bug-view-312.html",
    moduleId: null,
    moduleName: null,
    severity: 2,
    priority: null,
    status: "active",
    statusLabel: "Active",
    confirmed: false,
    author: null,
    assignee: null,
    createdAt: updatedAt,
    updatedAt,
    latestTaskId: null,
    latestStage: null,
  };
  stack.use(
    answerRpc(WS_METHODS.issueAutomationGetRemoteIssueDetail, () =>
      Effect.succeed({
        ...matchingIssue,
        stepsHtml: "",
        stepsMarkdown: "",
        imageUrls: [],
        openedBuild: "6",
        availableBuilds: [{ id: "7", name: "v1.2.0" }],
        availableUsers: [],
        comments: [],
      }),
    ),
  );
  const scans: IssueAutomationListRemoteIssuesInput[] = [];
  stack.use(
    answerRpc(
      WS_METHODS.issueAutomationListRemoteIssues,
      (input: IssueAutomationListRemoteIssuesInput) => {
        if ("issueKey" in input) {
          const issues =
            input.issueKey === "21051"
              ? [{ ...matchingIssue, key: input.issueKey, displayKey: "#21051", scopeId: "80" }]
              : [];
          return Effect.succeed({ issues, total: issues.length, page: 1, pageSize: 1 });
        }
        if (input.keyword !== "Pairing") {
          return Effect.succeed({ issues: [], total: 0, page: 1, pageSize: 25 });
        }
        scans.push(input);
        return Effect.succeed({
          issues: [
            { ...matchingIssue, scopeId: input.scopeId },
            {
              ...matchingIssue,
              scopeId: input.scopeId,
              key: "313",
              title: "Pairing already confirmed",
              confirmed: true,
            },
          ],
          total: 2,
          page: 1,
          pageSize: input.pageSize ?? 25,
        });
      },
    ),
  );
  const unsupportedScan = vi.fn(() =>
    Effect.die("Unknown request tag: issueAutomation.scanProfileIssues"),
  );
  stack.use(answerRpc(WS_METHODS.issueAutomationScanProfileIssues, unsupportedScan));
  const dispatch = vi.fn((input: IssueAutomationAnalyzeIssuesInput) =>
    input.repairFromTaskId === diagnosis.id
      ? Effect.sync(() =>
          publish({
            ...repair,
            workspaceSync: {
              ...repair.workspaceSync,
              message: "Waiting for local edits",
              waitingOn: { head: "old", tree: "tree", approved: true },
            },
          }),
        ).pipe(Effect.as({ tasks: [repair] }))
      : Effect.die("Expected a repair launched from the diagnosis report"),
  );
  stack.use(answerRpc(WS_METHODS.issueAutomationAnalyzeIssues, dispatch));
  const legacyPoll = vi.fn(() => Effect.die("The scan must not trigger polling"));
  stack.use(answerRpc(WS_METHODS.issueAutomationTriggerPoll, legacyPoll));
  const confirm = vi.fn(() =>
    Effect.sync(() =>
      publish({
        ...repair,
        workspaceSync: {
          ...repair.workspaceSync,
          status: "committed",
          message: "Committed to main",
        },
        stage: "completed",
        repairConfirmedAt: updatedAt,
      }),
    ),
  );
  stack.use(answerRpc(WS_METHODS.issueAutomationConfirmRepair, confirm));
  const writeBack = vi.fn(() => Effect.succeed({ ok: true }));
  stack.use(answerRpc(WS_METHODS.issueAutomationWriteBack, writeBack));

  await page.viewport(1200, 800);
  const router = getRouter(createMemoryHistory({ initialEntries: ["/issue-automation"] }));
  await router.load();
  stack.use(
    await render(<AppRoot router={router} />, {
      // AppRoot mounts the actual routes.
      router: false,
    }),
  );
  const setSnapshot = (next: IssueAutomationStateSnapshot) => {
    current = next;
    updates.dispatchEvent(new CustomEvent("snapshot", { detail: current }));
  };
  return {
    snapshot,
    setSnapshot,
    scope,
    wearId,
    saveRule,
    connectorId,
    scans,
    dispatch,
    legacyPoll,
    unsupportedScan,
    publish,
    repair,
    confirm,
    writeBack,
  };
}

it("requires a product-specific repository before dispatching an unconfigured product", async () => {
  await using stack = new AsyncDisposableStack();
  const { snapshot, setSnapshot, wearId, dispatch } = await mountWorkbench(stack);
  const repository = page.getByRole("button", { name: "Default target repository" });
  await repository.click();
  await page.getByRole("menuitemradio", { name: "Wear", exact: true }).click();
  setSnapshot({
    ...snapshot,
    supportsIssueKeyLookup: true,
    connectors: snapshot.connectors.map((connector) => ({
      ...connector,
      scopes: [...connector.scopes, { id: "80", name: "Another product" }],
    })),
  });
  const product = page.getByRole("button", { name: "Select ZenTao product" });
  await product.click();
  await page.getByRole("menuitemradio", { name: /Mobile app/ }).click();
  await expect.element(repository).toHaveTextContent("Wear");
  const search = page.getByRole("searchbox", { name: "Search issues" });
  await search.fill("#21051");
  await expect.element(product).toHaveTextContent("#80 · Another product");
  await expect.element(repository).toHaveTextContent("No linked repository");
  await expect.element(page.getByText("#21051", { exact: true })).toBeVisible();
  const diagnose = page.getByRole("button", { name: "Diagnose", exact: true }).first();
  await diagnose.click();
  await expect
    .element(page.getByRole("menuitemradio", { name: "Wear", exact: true }))
    .toBeVisible();
  await expect.element(page.getByText("Link a repository to product 80 first.")).toBeVisible();
  expect(dispatch).not.toHaveBeenCalled();
  await page.getByRole("menuitemradio", { name: "Wear", exact: true }).click();
  await expect.element(repository).toHaveTextContent("Wear");
  expect(dispatch).not.toHaveBeenCalled();
  dispatch.mockImplementationOnce(() => Effect.succeed({ tasks: [] }));
  await diagnose.click();
  await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(1));
  expect(dispatch.mock.calls[0]?.[0]).toMatchObject({
    scopeId: "80",
    overrideRepositories: {
      primaryProjectId: wearId,
      linkedProjectIds: [wearId],
      moduleMappings: [],
    },
  });
});

it("pauses a rule when its bound product is inaccessible", async () => {
  await using stack = new AsyncDisposableStack();
  const { snapshot, scope, setSnapshot } = await mountWorkbench(stack);
  await page.getByRole("button", { name: /^Automation/ }).click();
  await expect
    .element(page.getByRole("switch", { name: /Unconfirmed mobile issues/ }))
    .not.toBeChecked();
  setSnapshot({
    ...snapshot,
    connectors: snapshot.connectors.map((connector) => ({
      ...connector,
      scopes: [{ ...scope, id: "another-product" }],
    })),
  });
  await expect.element(page.getByRole("button", { name: "Scan now" })).toBeDisabled();
  await expect
    .element(
      page.getByText(
        "Rule paused because the bound product is inaccessible. Edit the rule to select another product.",
      ),
    )
    .toBeVisible();
  setSnapshot(snapshot);
  await expect.element(page.getByRole("button", { name: "Scan now" })).toBeEnabled();
});

it("edits rule execution, models and repository mappings", async () => {
  await using stack = new AsyncDisposableStack();
  const { saveRule, wearId } = await mountWorkbench(stack);
  await page.getByRole("button", { name: /^Automation/ }).click();
  await page.getByRole("button", { name: "Edit", exact: true }).last().click();
  const profileDialog = page.getByRole("dialog", { name: "Edit unattended rule" });
  await expect
    .element(profileDialog.getByRole("combobox", { name: "Execution mode" }))
    .toHaveTextContent("Diagnose the root cause only");
  const execution = profileDialog.getByRole("combobox", { name: "Execution mode" });
  await execution.click();
  await page
    .getByRole("option", { name: "Fix in an isolated worktree and mark as resolved" })
    .click();
  const writeToZenTao = profileDialog.getByRole("switch", {
    name: "Automatically write back to ZenTao",
  });
  await writeToZenTao.click();
  await expect
    .element(
      profileDialog.getByText(
        "After the fix is committed to the current branch, post the repair report and mark the bug as resolved in ZenTao.",
      ),
    )
    .toBeVisible();
  await writeToZenTao.click();
  await execution.click();
  await page.getByRole("option", { name: "Diagnose the root cause only" }).click();
  const primary = profileDialog.getByRole("button", { name: /Primary model/ });
  await expect.element(primary).toHaveTextContent("Opus 4.6");
  await primary.click();
  await page.getByPlaceholder("Search models...").fill("Opus");
  await expect.element(page.getByRole("option", { name: /Opus 4.6/ })).toBeVisible();
  await page.getByPlaceholder("Search models...").fill("GPT-5");
  await expect.element(page.getByRole("option", { name: /GPT-5.5/ })).toBeVisible();
  await expect.element(page.getByRole("option", { name: /GPT-5.4/ })).not.toBeInTheDocument();
  await page.getByRole("option", { name: /GPT-5.5/ }).click();
  await expect
    .element(profileDialog.getByRole("button", { name: /Cross-review model/ }))
    .toBeDisabled();
  const backgroundPolling = profileDialog.getByRole("switch", {
    name: "Enable background polling",
  });
  await expect.element(backgroundPolling).not.toBeChecked();
  await backgroundPolling.click();
  const interval = profileDialog.getByRole("spinbutton", { name: "Poll interval minutes" });
  const concurrency = profileDialog.getByRole("spinbutton", { name: "Max concurrency" });
  await interval.fill("");
  await concurrency.fill("");
  await expect.element(interval).toHaveProperty("value", "");
  await expect.element(concurrency).toHaveProperty("value", "");
  const keyword = profileDialog.getByPlaceholder("Keyword, e.g. Android / iOS / API");
  const targetRepo = profileDialog.getByRole("button", { name: "Target repo", exact: true });
  await expect.element(targetRepo).not.toBeInTheDocument();
  await profileDialog.getByRole("button", { name: "Add", exact: true }).click();
  await targetRepo.click();
  await page.getByRole("menuitemradio", { name: "Wear", exact: true }).click();
  await profileDialog.getByRole("button", { name: "Save rule" }).click();
  await expect.element(keyword).toHaveFocus();
  expect(saveRule).not.toHaveBeenCalled();
  await keyword.fill("  watch  ");
  await profileDialog.getByRole("button", { name: "Save rule" }).click();
  await expect.element(profileDialog).not.toBeInTheDocument();
  expect(saveRule).toHaveBeenCalledWith(
    expect.objectContaining({
      enabled: true,
      filter: expect.objectContaining({ pollIntervalMinutes: 5, maxConcurrency: 2 }),
      repositories: expect.objectContaining({
        moduleMappings: [{ pattern: "watch", projectId: wearId }],
      }),
      models: expect.objectContaining({ primaryModel: { instanceId: "codex", model: "gpt-5.5" } }),
    }),
  );
  await page.getByRole("button", { name: "Edit", exact: true }).last().click();
  await expect.element(keyword).toHaveValue("watch");
  await expect.element(targetRepo).toHaveTextContent("Wear");
  await profileDialog.getByRole("button", { name: "Cancel" }).click();
});

it("scans and selects matching issues without dispatching", async () => {
  await using stack = new AsyncDisposableStack();
  const { connectorId, scope, scans, dispatch, unsupportedScan, legacyPoll } =
    await mountWorkbench(stack);
  await page.getByRole("button", { name: /^Automation/ }).click();
  await page.getByRole("button", { name: "Scan now" }).click();
  await expect.element(page.getByText("Pairing screen stays blank")).toBeVisible();
  await expect.element(page.getByText("Pairing already confirmed")).not.toBeInTheDocument();
  const selectPage = page.getByRole("checkbox", { name: "Select all issues on this page" });
  await selectPage.click();
  await expect.element(page.getByRole("status").filter({ hasText: "1 selected" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Run batch" })).toBeVisible();
  await expect.element(page.getByText("Pairing screen stays blank")).toBeVisible();
  await page.getByRole("button", { name: "Clear selection" }).click();
  await expect.element(selectPage).not.toBeChecked();
  await expect.element(page.getByRole("button", { name: "Run batch" })).not.toBeInTheDocument();
  const scanInput = {
    supportsPauseStages: true,
    connectorId,
    scopeId: scope.id,
    browseType: "unresolved",
    keyword: "Pairing",
    page: 1,
    pageSize: 100,
  };
  expect(scans).toEqual([scanInput]);
  expect(dispatch).not.toHaveBeenCalled();
  expect(legacyPoll).not.toHaveBeenCalled();
  await page.getByRole("button", { name: "Clear rule filter" }).click();
  await expect.element(page.getByText("Pairing screen stays blank")).not.toBeInTheDocument();

  await page.getByRole("button", { name: /^Automation/ }).click();
  await page.getByRole("button", { name: "More rule actions" }).click();
  const ruleMenu = page.getByRole("menu");
  await expect.element(ruleMenu.getByRole("menuitem", { name: "Delete rule" })).toBeVisible();
  expect(ruleMenu.getByRole("menuitem").all()).toHaveLength(1);
  await userEvent.keyboard("{Escape}");
  await page.getByRole("button", { name: "Scan now" }).click();
  await expect.element(page.getByText("Pairing screen stays blank")).toBeVisible();
  expect(scans).toEqual([scanInput, scanInput]);
  expect(unsupportedScan).not.toHaveBeenCalled();
  expect(dispatch).not.toHaveBeenCalled();
});

it("groups run history and filters by status and project", async () => {
  await using stack = new AsyncDisposableStack();
  await mountWorkbench(stack);
  await page.getByRole("button", { name: /^Runs/ }).click();
  const projectFilter = page.getByRole("combobox", { name: "Project scope" });
  const storefront = page.getByRole("button", { name: "Storefront 2 items" });
  const mobile = page.getByRole("button", { name: "Mobile app 1 item" });
  await expect.element(storefront).toBeVisible();
  expect(storefront.element().compareDocumentPosition(mobile.element())).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  await expect.element(mobile).toHaveAttribute("aria-expanded", "true");
  await mobile.click();
  await expect.element(page.getByText("Pairing diagnosis")).not.toBeInTheDocument();
  await expect.element(page.getByText("Checkout diagnosis")).toBeVisible();
  await mobile.click();
  const runSearch = page.getByRole("searchbox", { name: "Search automation runs" });
  await runSearch.fill("Checkout");
  await expect.element(page.getByRole("button", { name: "Storefront 1 item" })).toBeVisible();
  await expect.element(mobile).not.toBeInTheDocument();
  await runSearch.fill("");
  await expect.element(storefront).toBeVisible();
  await page.getByRole("button", { name: /^Failed/ }).click();
  await expect.element(page.getByRole("button", { name: "Storefront 1 item" })).toBeVisible();
  await expect.element(mobile).not.toBeInTheDocument();
  await page.getByRole("button", { name: /^All 4$/ }).click();
  await expect.element(page.getByText("Checkout diagnosis")).toBeVisible();
  await projectFilter.click();
  await page.getByRole("option", { name: "Mobile app" }).click();
  await expect.element(page.getByText("Checkout diagnosis")).not.toBeInTheDocument();
  await expect.element(page.getByText("Pairing diagnosis")).toBeVisible();
  await projectFilter.click();
  await page.getByRole("option", { name: "All projects" }).click();
  await expect.element(page.getByText("Checkout diagnosis")).toBeVisible();

  await expect.element(page.getByText("Pairing diagnosis")).toBeVisible();
  await page.viewport(420, 800);
  await expect.element(page.getByText("Pairing diagnosis")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "View diagnosis" })).toBeVisible();
  await page.viewport(1200, 800);
  expect(page.getByText("Pairing diagnosis").all()).toHaveLength(1);
  const history = page.getByRole("button", { name: "Execution history · 2 runs" });
  await expect.element(history).toHaveAttribute("aria-expanded", "false");
  await history.click();
  await expect.element(page.getByText("Run 2", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Run 1", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Cancelled", { exact: true })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "View result" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "View logs" })).toBeVisible();
});

it("binds a run inspector status change to the selected task", async () => {
  await using stack = new AsyncDisposableStack();
  const { connectorId, writeBack } = await mountWorkbench(stack);
  await page.getByRole("button", { name: /^Runs/ }).click();
  await page.getByRole("button", { name: "View diagnosis" }).click();
  await page.getByRole("button", { name: "Update ZenTao issue status" }).click();
  await page.getByRole("menuitem", { name: "Confirm bug" }).click();
  expect(writeBack).toHaveBeenCalledWith({
    connectorId,
    action: { kind: "confirm", issueKey: "312", taskId: "attempt-2" },
  });
});

it("confirms and syncs a repair from its diagnosis report", async () => {
  await using stack = new AsyncDisposableStack();
  const { connectorId, publish, repair, confirm, writeBack } = await mountWorkbench(stack);
  await page.getByRole("button", { name: /^Runs/ }).click();
  await expect.element(page.getByRole("button", { name: "Start repair" })).not.toBeInTheDocument();
  await page.getByRole("button", { name: "View diagnosis" }).click();
  await page.getByRole("button", { name: "Start repair" }).click();
  await expect.element(page.getByRole("button", { name: "Review repair" })).toBeVisible();
  await expect.element(page.getByText("Applied and tested the repair")).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Sync repair to ZenTao" }))
    .not.toBeInTheDocument();
  await expect.element(page.getByText("Waiting for local edits")).toBeVisible();
  await expect.element(page.getByText("Sync pending").first()).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Confirm commit to main" }))
    .not.toBeInTheDocument();
  publish({
    ...repair,
    workspaceSync: { branch: "main", base: "older-target", repair: "repair", status: "pending" },
  });
  await expect.element(page.getByText("main@older-target")).toBeVisible();
  publish({
    ...repair,
    workspaceSync: {
      ...repair.workspaceSync,
      message: "Git needs attention",
      blocker: "git_error",
    },
  });
  await expect.element(page.getByRole("button", { name: "Retry sync to main" })).toBeVisible();
  await expect.element(page.getByText("Sync failed").first()).toBeVisible();
  await page.getByRole("button", { name: "Retry sync to main" }).click();
  await expect.element(page.getByText("Committed to main")).toBeVisible();
  expect(confirm).toHaveBeenLastCalledWith(
    expect.objectContaining({ intent: "retry", taskId: repair.id }),
  );
  publish(repair);
  await expect.element(page.getByText("Waiting for approval on main")).toBeVisible();
  await expect.element(page.getByText("main@abc123def4567890")).toBeVisible();
  await page.getByRole("button", { name: "Confirm commit to main" }).click();
  await expect.element(page.getByText("Committed to main")).toBeVisible();
  await expect.element(page.getByText("Code synced").first()).toBeVisible();
  await expect.element(page.getByText("Synced to ZenTao")).not.toBeInTheDocument();
  expect(confirm).toHaveBeenCalledWith({
    taskId: repair.id,
    intent: "confirm",
    workspaceBranch: "main",
    repairCommit: "repair",
    targetHead: "abc123def4567890",
  });
  publish({
    ...repair,
    workspaceSync: {
      ...repair.workspaceSync,
      status: "committed",
      repair: "published-repair",
      confirmationHead: "approved-target",
    },
  });
  await expect.element(page.getByText("main@approved-target")).toBeVisible();
  await page.getByRole("button", { name: "Confirm repair", exact: true }).click();
  expect(confirm).toHaveBeenLastCalledWith({
    taskId: repair.id,
    intent: "confirm",
    workspaceBranch: "main",
    repairCommit: "published-repair",
    targetHead: "approved-target",
  });
  expect(writeBack).not.toHaveBeenCalled();
  await page.getByRole("button", { name: "Sync repair to ZenTao" }).click();
  const dialog = page.getByRole("dialog", { name: "Sync repair to ZenTao" });
  const comment = dialog.getByRole("checkbox", { name: "Write repair comment" });
  const resolved = dialog.getByRole("checkbox", { name: "Mark as resolved" });
  const submit = dialog.getByRole("button", { name: "Confirm sync" });
  await expect.element(comment).not.toBeChecked();
  await expect.element(resolved).not.toBeChecked();
  await expect.element(submit).toBeDisabled();
  await resolved.click();
  await expect.element(submit).toBeDisabled();
  await dialog.getByRole("combobox", { name: "Resolved build" }).click();
  await page.getByRole("option", { name: "v1.2.0" }).click();
  await comment.click();
  await expect.element(dialog.getByText("Comment preview")).toBeVisible();
  await expect.element(dialog.getByText(/解决方案：保存成功后会刷新列表。/)).toBeVisible();
  await expect.element(dialog.getByText("Applied and tested the repair")).not.toBeInTheDocument();
  await submit.click();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(writeBack).toHaveBeenCalledExactlyOnceWith({
    connectorId,
    action: { kind: "sync_repair", taskId: repair.id, writeComment: true, resolvedBuild: "7" },
  });
});

it("previews the full repair in the associated thread without approving it", async () => {
  await using stack = new AsyncDisposableStack();
  const thread = threadWithHistory("saved-repair", 1);
  const { repair, publish, confirm, writeBack } = await mountWorkbench(stack, [thread]);
  const sha = "1234567890abcdef1234567890abcdef12345678";
  const base = "a".repeat(40);
  const target = "b".repeat(40);
  const tree = "c".repeat(40);
  const range = { base: target, head: tree };
  const requests: ReviewDiffPreviewInput[] = [];
  stack.use(
    answerRpc(WS_METHODS.reviewGetDiffPreview, (input: ReviewDiffPreviewInput) => {
      requests.push(input);
      const path = input.file?.path;
      return Effect.succeed({
        cwd: input.cwd,
        generatedAt: DateTime.makeUnsafe(0),
        sources: [
          {
            kind: "commit",
            id: sha,
            title: "Repair",
            baseRef: target,
            headRef: tree,
            files: (path ? [path] : ["first.ts", "last.ts"]).map((path) => ({
              path,
              previousPath: null,
              additions: 1,
              deletions: 1,
            })),
            diff: path
              ? `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-before\n+after\n`
              : "",
            patchesDeferred: !path,
            diffHash: path ?? "metadata",
            truncated: false,
          },
        ],
      });
    }),
  );
  await page.getByRole("button", { name: /^Runs/ }).click();
  publish({
    ...repair,
    primaryThreadId: thread.id,
    workspaceSync: {
      ...repair.workspaceSync,
      base,
      confirmationHead: target,
      previewTree: tree,
      repair: sha,
      blocker: "branch_changed",
    },
  });
  await page.getByRole("button", { name: "Review repair" }).click();
  await page.getByRole("button", { name: `View commit ${sha}` }).click();
  const ref = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, ref)).toBe("diff");
  expect(selectThreadDiffPanelSelection(useDiffPanelStore.getState(), ref)).toMatchObject({
    kind: "commit",
    sha,
    commitRange: range,
  });
  await expect.element(page.getByText("first.ts", { exact: true }).first()).toBeVisible();
  await expect.element(page.getByText("last.ts", { exact: true }).first()).toBeVisible();
  await vi.waitFor(() =>
    expect(requests.some((request) => request.file?.path === "first.ts")).toBe(true),
  );
  for (const request of requests)
    expect(request).toMatchObject({ commitSha: sha, commitRange: range });
  expect(confirm).not.toHaveBeenCalled();
  expect(writeBack).not.toHaveBeenCalled();
});

it("opens the all-time analytics view with the keyboard", async () => {
  await using stack = new AsyncDisposableStack();
  await mountWorkbench(stack);
  await page.getByRole("button", { name: "Analytics", exact: true }).click();
  const allTime = page.getByRole("button", { name: "All time", exact: true });
  await expect.element(allTime).toBeVisible();
  (allTime.element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText("Issues covered")).toBeVisible();
  await expect.element(page.getByText("Run outcomes (including retries)")).toBeVisible();
});

it("filters historical runs before paging and keeps project choices across pages", async () => {
  await using stack = new AsyncDisposableStack();
  const { snapshot, setSnapshot, connectorId } = await mountWorkbench(stack);
  const recent = {
    ...snapshot.tasks[0]!,
    id: IssueAutomationTaskId.make("recent"),
    scopeId: "5",
    scopeName: "Mobile app",
    issueTitle: "Recent run",
    stage: "failed" as const,
    execution: {
      instanceKey: "A",
      requiresWorkspaceSync: false,
      reviewRequired: false,
      autoWriteComment: false,
    },
  };
  const older = {
    ...recent,
    id: IssueAutomationTaskId.make("older"),
    scopeId: "8",
    scopeName: "Archive",
    issueKey: "91",
    displayKey: "#91",
    issueTitle: "Oldest pairing failure",
  };
  const summary = vi.fn(() =>
    Effect.succeed({
      total: 1001,
      completed: 0,
      stageCounts: [{ stage: "failed" as const, count: 1001 }],
      projects: [recent, older].map((t) => ({
        connectorId,
        scopeId: t.scopeId,
        instanceKey: "A",
        scopeName: t.scopeName,
        issueUrl: t.issueUrl,
      })),
    }),
  );
  stack.use(answerRpc(WS_METHODS.issueAutomationFirstPass, summary));
  const history = vi.fn((input: IssueAutomationHistoryInput) => {
    const filtered = input.keyword === "pairing" || input.project?.scopeId === "8";
    return Effect.succeed(
      input.page
        ? { tasks: [filtered || input.page.index > 0 ? older : recent] }
        : { stageCounts: [{ stage: "failed" as const, count: filtered ? 1 : 1001 }] },
    );
  });
  stack.use(answerRpc(WS_METHODS.issueAutomationHistory, history));
  setSnapshot({
    ...snapshot,
    supportsFirstPassQuery: true,
    supportsHistoryQuery: true,
    connectors: snapshot.connectors.map((c) => ({ ...c, instanceKey: "A" })),
    tasks: Array.from({ length: 1000 }, (_, index) => ({
      ...recent,
      id: IssueAutomationTaskId.make(`visible-${index}`),
    })),
  });
  await page.getByRole("button", { name: /^Runs/ }).click();
  await expect.element(page.getByRole("button", { name: "All 1001", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Next page" }).click();
  await expect.element(page.getByText("Oldest pairing failure")).toBeVisible();
  await page.getByRole("searchbox", { name: "Search automation runs" }).fill("pairing");
  await expect.element(page.getByRole("button", { name: "All 1", exact: true })).toBeVisible();
  expect(history).toHaveBeenCalledWith({ keyword: "pairing", page: { index: 0, stages: [] } });
  await page.getByRole("combobox", { name: "Project scope" }).click();
  await page.getByRole("option", { name: "Archive", exact: true }).click();
  await expect.element(page.getByText("Oldest pairing failure")).toBeVisible();
  await page.getByRole("button", { name: "Analytics", exact: true }).click();
  await page.getByRole("button", { name: "All time", exact: true }).click();
  await expect.element(page.getByText(/Other metrics use the/)).toBeVisible();
  await page.getByRole("button", { name: /Completion rate/ }).click();
  await expect.element(page.getByText("Recent run")).toBeVisible();
  const summaryRequests = summary.mock.calls.length;
  await page.getByRole("button", { name: "Next page" }).click();
  await expect.element(page.getByText("Oldest pairing failure")).toBeVisible();
  expect(summary.mock.calls).toHaveLength(summaryRequests);
  await page.getByRole("combobox", { name: "Project scope" }).click();
  await expect.element(page.getByRole("option", { name: "Mobile app", exact: true })).toBeVisible();
  await page.getByRole("option", { name: "Archive", exact: true }).click();
  await expect.element(page.getByRole("button", { name: "All 1", exact: true })).toBeVisible();
  await page.getByRole("searchbox", { name: "Search automation runs" }).fill("pairing");
  await vi.waitFor(() =>
    expect(history).toHaveBeenCalledWith(
      expect.objectContaining({
        keyword: "pairing",
        project: { connectorId, scopeId: "8", instanceKey: "A" },
        page: { index: 0, stages: [] },
      }),
    ),
  );
  await expect.element(page.getByText("Oldest pairing failure")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Next page" })).not.toBeInTheDocument();
});
