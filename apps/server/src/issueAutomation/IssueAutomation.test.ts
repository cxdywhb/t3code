import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  EventId,
  IssueAutomationPlatformKind,
  GitCommandError,
  IssueAutomationConnectorId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
  type IssueAutomationSaveProfileInput,
  type IssueAutomationConnector,
  IssueAutomationTaskId,
  type IssueAutomationWriteBackAction,
  type OrchestrationProjectShell,
  type OrchestrationV2Run,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { FetchHttpClient, HttpClient } from "effect/http";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as GitWorkflow from "../git/GitWorkflowService.ts";
import { OrchestratorProjectionError } from "../orchestration-v2/Orchestrator.ts";
import {
  emptyProjection,
  ProjectionStoreThreadNotFoundError,
} from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadIssueService from "../orchestration-v2/ThreadIssueService.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ProjectService from "../project/ProjectService.ts";
import {
  extractZenTaoImageUrls,
  markdownToZenTaoHtml,
  normalizeZenTaoBaseUrl,
  sortZenTaoScopesDesc,
  zenTaoHtmlToMarkdown,
} from "./connectors/zentao/ZenTaoClient.ts";
import { sendFeishuTaskNotification } from "./FeishuTaskNotification.ts";
import * as IssueAutomationRepository from "./IssueAutomationRepository.ts";
import * as IssueAutomationService from "./IssueAutomationService.ts";
import { resolveTargetRepositories } from "./MultiRepoRouter.ts";
import type { IssuePlatformPlugin, PlatformIssueDetail } from "./plugin/IssuePlatformPlugin.ts";
import * as PluginRegistry from "./plugin/PluginRegistry.ts";
import { resolveRepairBuild } from "./repairBuild.ts";

describe("ZenTaoClient helpers", () => {
  it("normalizes page URLs and controller suffixes to the ZenTao root", () => {
    expect(normalizeZenTaoBaseUrl("https://zentao.example.com/zentao/bug-browse.html")).toBe(
      "https://zentao.example.com/zentao",
    );
    expect(normalizeZenTaoBaseUrl("https://zentao.example.com/zentao/index.php")).toBe(
      "https://zentao.example.com/zentao",
    );
    expect(normalizeZenTaoBaseUrl("https://pms.example.com/api.php/v1/tokens")).toBe(
      "https://pms.example.com",
    );
  });

  it("extracts inline ZenTao image URLs and converts steps HTML to Markdown", () => {
    const html = `
      <p><strong>【重现步骤】</strong></p>
      <p>1. 打开系统设置页</p>
      <p><img onload="setImageSize(this,0)" src="/zentao/file-read-10001.png" alt="" /></p>
      <p><img src="{10002.jpg}" alt="" /></p>
      <p><a href="https://feedback.pt.xiaomi.com/#/detail?id=8492&amp;token=private">查看反馈</a></p>
    `;
    const base = "https://zentao.example.com/zentao";
    const images = extractZenTaoImageUrls(html, base);
    expect(images).toEqual([
      "https://zentao.example.com/zentao/file-read-10001.png",
      "https://zentao.example.com/zentao/file-read-10002.jpg",
    ]);

    const md = zenTaoHtmlToMarkdown(html, base);
    expect(md).toContain("**【重现步骤】**");
    expect(md).toContain("https://zentao.example.com/zentao/file-read-10001.png");
    expect(md).toContain("小米运动健康反馈 ID 8492");
    expect(md).not.toContain("private");
  });

  it("converts Markdown diagnosis reports into ZenTao HTML comments", () => {
    const html = markdownToZenTaoHtml(
      "## 问题根因分析\n- 位于 `OrderService.ts:42` 缺少空指针校验\n```ts\nif (!order) return;\n```",
    );
    expect(html).toContain("<strong>【问题根因分析】</strong>");
    expect(html).toContain("<code>OrderService.ts:42</code>");
    expect(html).toContain('<pre class="prettyprint">if (!order) return;</pre>');
  });

  it("sorts ZenTao product scopes by numeric ID descending so newer projects appear first", () => {
    const sorted = sortZenTaoScopesDesc([
      { id: "22", name: "Example Product A" },
      { id: "105", name: "Example Product C" },
      { id: "9", name: "Legacy Example" },
      { id: "83", name: "Example Product B" },
    ]);
    expect(sorted.map((s) => s.id)).toEqual(["105", "83", "22", "9"]);
  });
});

it("matches only a unique release build for the repaired platforms", () => {
  const detail = {
    openedBuild: "12,27",
    availableBuilds: [
      { id: "12", name: "固件1" },
      { id: "27", name: "米家170，穿戴45" },
      { id: "83", name: "米家171, 穿戴46" },
      { id: "90", name: "米家175，穿戴45" },
    ],
  };
  const report = (home: string, wear: string) =>
    `发布版本：固件1 → =\n发布版本：米家170 → ${home}\n发布版本：穿戴45 → ${wear}`;
  for (const next of ["米家170", "米家0170", "米家169", "穿戴45", "待发布"]) {
    const single = {
      openedBuild: "1",
      availableBuilds: [
        { id: "1", name: "米家170" },
        ...(next === "米家170" ? [] : [{ id: "2", name: next }]),
      ],
    };
    expect(resolveRepairBuild(single, `发布版本：米家170 → ${next}`).build, next).toBeUndefined();
  }
  expect(resolveRepairBuild(detail, report("+1", "+1")).build?.id).toBe("83");
  expect(resolveRepairBuild(detail, report("米家175", "=")).build?.id).toBe("90");
  expect(resolveRepairBuild(detail, report("+1", "待确认")).build).toBeUndefined();
  expect(resolveRepairBuild(detail, report("+1", "=")).build).toBeUndefined();
  expect(resolveRepairBuild(detail, "").build).toBeUndefined();
  expect(
    resolveRepairBuild(
      {
        ...detail,
        availableBuilds: [...detail.availableBuilds, { id: "99", name: "米家171，穿戴46" }],
      },
      report("+1", "+1"),
    ).build,
  ).toBeUndefined();
});

describe("MultiRepoRouter", () => {
  const pWeb = ProjectId.make("proj-web");
  const pApi = ProjectId.make("proj-api");
  const pWorker = ProjectId.make("proj-worker");

  const availableProjects: ReadonlyArray<OrchestrationProjectShell> = [
    {
      id: pWeb,
      title: "storefront-web",
      workspaceRoot: "/repos/storefront-web",
      defaultModelSelection: null,
      scripts: [],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
    {
      id: pApi,
      title: "checkout-api",
      workspaceRoot: "/repos/checkout-api",
      defaultModelSelection: null,
      scripts: [],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
    {
      id: pWorker,
      title: "billing-worker",
      workspaceRoot: "/repos/billing-worker",
      defaultModelSelection: null,
      scripts: [],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  ];

  it("routes by explicit module/keyword rule first and preserves sibling reference repos", () => {
    const routed = resolveTargetRepositories({
      binding: {
        primaryProjectId: pApi,
        linkedProjectIds: [pWeb, pApi, pWorker],
        moduleMappings: [
          { pattern: "前端", projectId: pWeb },
          { pattern: "账单", projectId: pWorker },
        ],
      },
      availableProjects,
      moduleName: "商城前端",
      issueTitle: "【前端】多语言文案换行异常",
      stepsMarkdown: "",
    });

    expect(routed.targetProjectId).toBe(pWeb);
    expect(routed.referenceProjectIds).toEqual([pApi, pWorker]);
  });

  it("falls back to repository name match in steps/stacktrace, then primary repo", () => {
    const byHeuristic = resolveTargetRepositories({
      binding: {
        primaryProjectId: pWeb,
        linkedProjectIds: [pWeb, pApi],
        moduleMappings: [],
      },
      availableProjects,
      moduleName: null,
      issueTitle: "订单分页查询返回 500",
      stepsMarkdown: "报错日志来自 checkout-api/src/orders.ts",
    });
    expect(byHeuristic.targetProjectId).toBe(pApi);
    expect(byHeuristic.referenceProjectIds).toEqual([pWeb]);
  });
});

it.effect("handles diagnosis retries, repair review and write-back, and Feishu notifications", () =>
  Effect.gen(function* () {
    const quietRuns = new Map<ThreadId, OrchestrationV2Run>();
    const pendingInputs = new Set<RunId>();
    const threeQuestions = yield* Deferred.make<void>();
    const answerQuestions = yield* Deferred.make<void>();
    const otherRuleStarted = yield* Deferred.make<void>();
    const quietTracking = new Set<RunId>();
    const threeStarted = yield* Deferred.make<void>();
    const fourthStarted = yield* Deferred.make<void>();
    const releaseQuiet = yield* Deferred.make<void>();
    const resolverWaiting = yield* Deferred.make<void>();
    const releaseResolver = yield* Deferred.make<void>();
    let holdResolver = false;
    let discardRepair = false;
    const pollStarted = yield* Deferred.make<void>();
    const finishPoll = yield* Deferred.make<void>();
    const cancellableTaskStarted = yield* Deferred.make<void>();
    const runWaiting = yield* Deferred.make<void>();
    const stopRequested = yield* Deferred.make<void>();
    const confirmStop = yield* Deferred.make<void>();
    const repairWaiting = yield* Deferred.make<void>();
    const answerRepair = yield* Deferred.make<void>();
    const pauseRunWaiting = yield* Deferred.make<void>();
    const pauseRequested = yield* Deferred.make<void>();
    const confirmPause = yield* Deferred.make<void>();
    const stalePollStarted = yield* Deferred.make<void>();
    const releaseStalePoll = yield* Deferred.make<void>();
    let testRulePause = false;
    let holdPoll = false;
    const outbound: Array<{ readonly url: string; readonly body: unknown }> = [];
    const writeBacks: IssueAutomationWriteBackAction[] = [];
    const startedTitles: string[] = [];
    const startedMessages: ThreadLaunchService.ThreadLaunchInitialMessage[] = [];
    const project: OrchestrationProjectShell = {
      id: ProjectId.make("proj-example"),
      title: "example-app",
      workspaceRoot: "/repos/example-app",
      defaultModelSelection: null,
      scripts: [],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    const routedProject = {
      ...project,
      id: ProjectId.make("proj-routed"),
      title: "routed-app",
    };
    const webhook = "https://open.feishu.cn/open-apis/bot/v2/hook/test-webhook";
    const baseUrl = "https://zentao.example.com/zentao";
    const scope = { id: "5", name: "好轻 App" };
    const platform = IssueAutomationPlatformKind.make("zentao");
    const threadId = ThreadId.make("thread:issue-diagnosis:2849");
    const missingThreadId = ThreadId.make("thread:issue-diagnosis:removed");
    const deletedThreadId = ThreadId.make("thread:issue-diagnosis:deleted");
    const oldRunId = RunId.make("run:issue-2849:1");
    const newRunId = RunId.make("run:issue-2849:2");
    const repairThreadId = ThreadId.make("thread:repair-2849");
    const repairRunId = RunId.make("run:repair-2849");
    const resolutionId = ThreadId.make("thread:resolve");
    let resolutionBranch = "";
    let resolutionMessageId = MessageId.make("resolution");
    let waitForEdits = false;
    let gitBusy = false;
    let syncAttempts = 0;
    let evidenceReport: string | undefined;
    let pathChecks = 0;
    let movedHead: string | undefined;
    const confirmedHeads: Array<string | undefined> = [];
    let targetBranch = "main";
    let producesRepair = true;
    let acceptsWriteBack = true;
    let reviewChangedCandidate = false;
    let holdWriteBack = false;
    const writeStarted = yield* Deferred.make<void>();
    const releaseWrite = yield* Deferred.make<void>();
    const autoResolveIssues = [
      "2860",
      "2861",
      "2862",
      "2863",
      "2864",
      "2865",
      "2866",
      "2867",
      "2868",
      "2869",
      "2870",
      "2871",
      "2872",
    ];
    let repairWaitTimedOut = false;
    const timeoutRunId = RunId.make("run:issue-2846:timeout");
    let failedModelRun: OrchestrationV2Run | undefined;
    const providerError = "Selected model is at capacity. Please try a different model.";
    let repairMessageId = MessageId.make("repair-message");
    let repairBranch = "";
    const at = DateTime.makeUnsafe("2026-11-24T00:00:00Z");
    const instanceId = ProviderInstanceId.make("codex");
    const modelSelection = { instanceId, model: "example" };
    const runs: OrchestrationV2Run[] = [];
    const makeRun = (
      id: RunId,
      messageId: MessageId,
      status: OrchestrationV2Run["status"],
    ): OrchestrationV2Run => ({
      id,
      threadId,
      ordinal: runs.length + 1,
      providerInstanceId: instanceId,
      modelSelection,
      providerThreadId: null,
      userMessageId: messageId,
      rootNodeId: null,
      activeAttemptId: null,
      status,
      requestedAt: at,
      startedAt: at,
      completedAt: status === "running" ? null : at,
      checkpointId: null,
      contextHandoffId: null,
    });
    const baseProjection = emptyProjection({
      id: EventId.make("event:issue-2849"),
      type: "thread.created",
      threadId,
      occurredAt: at,
      payload: {
        id: threadId,
        projectId: project.id,
        title: "Diagnosis",
        createdBy: "user",
        creationSource: "web",
        providerInstanceId: instanceId,
        modelSelection,
        runtimeMode: "approval-required",
        interactionMode: "default",
        branch: "main",
        worktreePath: null,
        activeProviderThreadId: null,
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
        forkedFrom: null,
        createdAt: at,
        updatedAt: at,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
        deletedAt: null,
      },
    });
    const reply = (runId: RunId, text: string) => ({
      id: MessageId.make(`reply:${runId}`),
      threadId,
      runId,
      nodeId: null,
      role: "assistant" as const,
      createdBy: "agent" as const,
      creationSource: "provider" as const,
      text,
      attachments: [],
      streaming: false,
      createdAt: at,
      updatedAt: at,
    });
    let oldPermissions = false;
    const diagnosisReport = [
      "New diagnosis",
      "执行依据：本机 AGENTS.md、src/AGENTS.md，技能 example-review",
      "代码位置：/repos/example-app/records.ts",
      "",
      "## 禅道评论",
      "问题原因：保存记录后，列表仍显示旧数据。",
      "解决方案：建议在保存成功后刷新列表。",
    ].join("\n");
    const finalItem = (runId: RunId, owner = threadId) => ({
      id: TurnItemId.make(`final:${runId}`),
      type: "assistant_message" as const,
      threadId: owner,
      runId,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      status: "completed" as const,
      title: null,
      startedAt: at,
      completedAt: at,
      updatedAt: at,
      phase: "final_answer" as const,
      messageId: MessageId.make(`reply:${runId}`),
      text: "",
      streaming: false,
    });
    const reportRun = makeRun(newRunId, MessageId.make("question"), "completed");
    const reportItem = finalItem(newRunId);
    const answer = reply(newRunId, diagnosisReport);
    const mainRoot = NodeId.make("main-root");
    const mainNode = {
      id: NodeId.make("main-answer"),
      runId: newRunId,
      threadId,
      parentNodeId: mainRoot,
      rootNodeId: mainRoot,
      kind: "assistant_message" as const,
      status: "completed" as const,
      countsForRun: false,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      runtimeRequestId: null,
      checkpointScopeId: null,
      startedAt: at,
      completedAt: at,
    };
    const childNode = {
      ...mainNode,
      id: NodeId.make("child-answer"),
      parentNodeId: NodeId.make("subagent"),
    };
    const childAnswer = {
      ...answer,
      id: MessageId.make("child-reply"),
      nodeId: childNode.id,
      text: "Delegated detail",
    };
    for (const driver of ["codex", "claudeAgent", "cursor", "pi", "muse", "opencode"]) {
      const { phase: _phase, ...unphased } = reportItem;
      const mainItem = {
        ...unphased,
        ...(driver === "claudeAgent" ? { phase: "final_answer" as const } : {}),
        nodeId: mainNode.id,
        nativeItemRef: {
          driver: ProviderDriverKind.make(driver),
          nativeId: "answer",
          strength: "strong" as const,
        },
      };
      const run = {
        ...reportRun,
        rootNodeId: mainRoot,
        providerInstanceId: ProviderInstanceId.make("custom"),
      };
      const asyncQuestion = {
        ...answer,
        id: MessageId.make("late-async-question"),
        nodeId: mainRoot,
        text: "One more question?",
      };
      const transcript = {
        nodes: [mainNode, childNode],
        messages: [{ ...answer, nodeId: mainNode.id }, childAnswer, asyncQuestion],
        turnItems: [
          mainItem,
          { ...reportItem, ordinal: 2, nodeId: childNode.id, messageId: childAnswer.id },
          {
            ...reportItem,
            ordinal: 3,
            nodeId: mainRoot,
            messageId: asyncQuestion.id,
            delivery: "async" as const,
          },
        ],
      };
      expect(IssueAutomationService.finalDiagnosisText(transcript, run)).toBe(diagnosisReport);
      expect(
        IssueAutomationService.finalDiagnosisText(
          { ...transcript, turnItems: [mainItem], messages: [answer, childAnswer] },
          run,
        ),
      ).toBe(diagnosisReport);
      if (!mainItem.phase) {
        expect(
          IssueAutomationService.finalDiagnosisText(
            { ...transcript, turnItems: [mainItem], messages: [answer, asyncQuestion] },
            run,
          ),
        ).toBeNull();
      }
    }
    for (const turnItems of [
      [],
      [{ ...reportItem, phase: "commentary" as const }],
      [{ ...reportItem, delivery: "async" as const }],
      [{ ...reportItem, nodeId: NodeId.make("child") }],
    ]) {
      expect(
        IssueAutomationService.finalDiagnosisText(
          { nodes: [], turnItems, messages: [answer] },
          reportRun,
        ),
      ).toBeNull();
    }
    expect(
      IssueAutomationService.finalDiagnosisText(
        { nodes: [], turnItems: [reportItem], messages: [{ ...answer, streaming: true }] },
        reportRun,
      ),
    ).toBeNull();
    expect(
      IssueAutomationService.finalDiagnosisText(
        { nodes: [], turnItems: [reportItem], messages: [answer] },
        reportRun,
      ),
    ).toBe(diagnosisReport);
    let latestAnswer = diagnosisReport;
    const projection = () => ({
      ...baseProjection,
      turnItems: failedModelRun
        ? [
            finalItem(newRunId),
            {
              type: "error" as const,
              id: TurnItemId.make("capacity-error"),
              runId: failedModelRun.id,
              threadId,
              nodeId: failedModelRun.rootNodeId,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 1,
              status: "failed" as const,
              title: null,
              startedAt: at,
              completedAt: at,
              updatedAt: at,
              failure: {
                class: "unknown" as const,
                message: providerError,
                code: null,
                retryable: null,
              },
            },
          ]
        : [finalItem(newRunId)],
      thread: oldPermissions
        ? { ...baseProjection.thread, runtimeMode: "full-access" as const }
        : baseProjection.thread,
      runs: [...runs],
      messages: [
        ...(runs.length > 1
          ? [
              reply(newRunId, latestAnswer),
              {
                ...reply(newRunId, "补充日志"),
                role: "user" as const,
                createdBy: "user" as const,
                id: runs[1]!.userMessageId,
              },
            ]
          : []),
        reply(oldRunId, "Cancelled diagnosis fragment"),
      ],
    });
    const repairRun = () => ({
      ...makeRun(repairRunId, repairMessageId, "completed"),
      threadId: repairThreadId,
      ordinal: 1,
    });
    const repairReport = [
      "Applied and tested the repair",
      "执行依据：本机 AGENTS.md、src/AGENTS.md，未使用技能",
      "发布版本：v1.1.9 → +1",
      "",
      "## 禅道评论",
      "问题原因：保存记录后，列表仍显示旧数据。",
      "解决方案：保存成功后会刷新列表。",
    ].join("\n");
    const reviewReport = "执行依据：本机 AGENTS.md，技能 example-review\n【审查通过】";
    const repairProjection = () => ({
      ...baseProjection,
      thread: {
        ...baseProjection.thread,
        id: repairThreadId,
        worktreePath: "/repos/example-worktree",
        branch: repairBranch,
      },
      turnItems: [finalItem(repairRunId, repairThreadId)],
      runs: [repairRun()],
      messages: [
        {
          ...reply(
            repairRunId,
            reviewChangedCandidate ? reviewReport : (evidenceReport ?? repairReport),
          ),
          threadId: repairThreadId,
        },
      ],
      checkpoints: [
        {
          id: CheckpointId.make("repair-checkpoint"),
          threadId: repairThreadId,
          scopeId: CheckpointScopeId.make("repair-scope"),
          runId: repairRunId,
          nodeId: NodeId.make("repair-node"),
          parentCheckpointId: null,
          ordinalWithinScope: 1,
          appRunOrdinal: 1,
          ref: CheckpointRef.make("refs/t3/checkpoint/repair"),
          status: "ready" as const,
          files: [],
          filesTotal: { count: 1, additions: 1, deletions: 0 },
          capturedAt: at,
        },
      ],
    });
    const resolutionProjection = () => {
      const original = repairProjection();
      return {
        ...original,
        thread: {
          ...original.thread,
          id: resolutionId,
          branch: resolutionBranch,
          worktreePath: "/repos/resolver",
        },
        runs: [{ ...repairRun(), threadId: resolutionId, userMessageId: resolutionMessageId }],
        messages: [
          {
            ...reply(repairRunId, "Verified both changes\n【冲突验证通过】"),
            threadId: resolutionId,
          },
        ],
      };
    };
    let detail: PlatformIssueDetail = {
      key: "2846",
      displayKey: "#2846",
      scopeId: scope.id,
      scopeName: scope.name,
      title: "体重记录未刷新",
      url: `${baseUrl}/bug-view-2846.html`,
      moduleId: null,
      moduleName: null,
      severity: null,
      priority: null,
      status: "resolved",
      statusLabel: "已解决",
      confirmed: true,
      author: null,
      assignee: "陈晓",
      createdAt: "2026-11-24T00:00:00.000Z",
      updatedAt: "2026-11-24T00:00:00.000Z",
      stepsHtml: "",
      stepsMarkdown: "打开体重记录页面，查看最新记录。",
      imageUrls: [],
      openedBuild: "",
      availableBuilds: [],
      availableUsers: [],
      comments: [],
    };
    let detailReads = 0;
    const plugin: IssuePlatformPlugin = {
      kind: platform,
      descriptor: {
        platform,
        displayName: "ZenTao",
        description: "",
        implemented: true,
        scopeNoun: "产品",
        issueNoun: "Bug",
        authFields: [],
      },
      normalizeBaseUrl: (url) => url,
      probeAndListScopes: () =>
        Effect.succeed({
          writeActions: ["comment", "resolve"],
          scopes: [scope],
        }),
      listIssues: ({ page, pageSize, browseType, keyword, scopeId }) => {
        if (browseType === "all") {
          expect({ keyword, scopeId }).toEqual({ keyword: "体重", scopeId: scope.id });
          const matched = { ...detail, severity: 1, confirmed: false, assignee: "Chen (chen)" };
          return Effect.succeed({
            items:
              page === 1
                ? [
                    { ...matched, confirmed: true },
                    { ...matched, severity: 3 },
                    { ...matched, assignee: "Someone else" },
                  ]
                : Array.from({ length: 26 }, (_, index) => ({
                    ...matched,
                    key: String(3000 + index),
                  })),
            total: pageSize + 26,
            page,
            pageSize,
          });
        }
        if (testRulePause) {
          const keys = holdPoll ? ["2853"] : ["2851", "2852"];
          const pageResult = {
            items: keys.map((key) => ({
              ...detail,
              key,
              displayKey: `#${key}`,
              status: "active" as const,
            })),
            total: keys.length,
            page,
            pageSize,
          };
          return holdPoll
            ? Deferred.succeed(stalePollStarted, undefined).pipe(
                Effect.andThen(Deferred.await(releaseStalePoll)),
                Effect.as(pageResult),
              )
            : Effect.succeed(pageResult);
        }
        const { reactivatedAt: _omitted, ...summary } = detail;
        return Deferred.succeed(pollStarted, undefined).pipe(
          Effect.andThen(Deferred.await(finishPoll)),
          Effect.as({ items: [{ ...summary, status: "active" }], total: 1, page: 1, pageSize: 30 }),
        );
      },
      downloadAttachment: ({ issueKey, maxBytes }) =>
        Effect.succeed((maxBytes ?? 0) - (issueKey === "budget-short" ? 1 : 0)),
      findIssueByKey: ({ issueKey }) => Effect.succeed({ ...detail, key: issueKey }),
      getIssueDetail: ({ issueKey }) => {
        detailReads++;
        if (issueKey.startsWith("budget-"))
          return Effect.succeed({
            ...detail,
            key: issueKey,
            stepsMarkdown: "米家反馈日志，反馈 ID 4120",
            evidenceFiles: [{ id: "1", kind: "log" as const, filename: "现场附件.log", url: null }],
          });
        return issueKey === "2847"
          ? Deferred.succeed(cancellableTaskStarted, undefined).pipe(Effect.andThen(Effect.never))
          : Effect.succeed(
              issueKey.startsWith("quiet-") ||
                issueKey === "2849" ||
                autoResolveIssues.includes(issueKey) ||
                (testRulePause && ["2851", "2852", "2856", "2857"].includes(issueKey))
                ? {
                    ...detail,
                    key: issueKey,
                    displayKey: `#${issueKey}`,
                    status: "active",
                    moduleName: issueKey === "2856" ? "Routed module" : detail.moduleName,
                    stepsMarkdown:
                      issueKey === "2857"
                        ? "米家反馈日志，反馈 ID 4120、反馈 ID 43"
                        : issueKey === "2856"
                          ? "米家反馈日志，反馈 ID 4120"
                          : detail.stepsMarkdown,
                    statusLabel: "激活",
                    openedBuild: "2",
                    availableBuilds: [
                      { id: "2", name: "v1.1.9" },
                      { id: "7", name: "v1.2.0" },
                      ...(issueKey === "2867" ? [] : [{ id: "62", name: "v1.1.10" }]),
                    ],
                  }
                : detail,
            );
      },
      writeBack: ({ action }) =>
        Effect.gen(function* () {
          if (holdWriteBack) {
            yield* Deferred.succeed(writeStarted, undefined);
            yield* Deferred.await(releaseWrite);
          }
          writeBacks.push(action);
          return { ok: acceptsWriteBack };
        }),
    };
    const dependencies = Layer.mergeAll(
      NodeServices.layer,
      IssueAutomationRepository.layer.pipe(Layer.provide(Sqlite.layerMemory)),
      Layer.succeed(PluginRegistry.IssuePlatformPluginRegistry, {
        descriptors: [plugin.descriptor],
        get: () => plugin,
        requirePlugin: () => Effect.succeed(plugin),
      }),
      ServerSecretStore.layer.pipe(
        Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-issue-feishu-" })),
        Layer.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
      ),
      Layer.mock(ProjectService.ProjectService)({
        listShells: () => Effect.succeed([project, routedProject]),
      }),
      Layer.mock(GitWorkflow.GitWorkflowService)({
        currentBranch: () => Effect.succeed(targetBranch),
        resolveRepairBase: () => Effect.succeed("base"),
        prepareWorkspaceRepair: () =>
          Effect.succeed(
            producesRepair ? (reviewChangedCandidate ? "new-repair" : "repair") : null,
          ),
        finishRepairResolution: (_cwd, source, branch, conflict) => {
          expect(source).toBe("/repos/resolver");
          expect({ branch, conflict }).toMatchObject({
            branch: resolutionBranch,
            conflict: { head: "main-head" },
          });
          if (discardRepair)
            return Effect.fail(
              new GitCommandError({
                operation: "repairWorkspace",
                cwd: source,
                command: "git",
                detail: "冲突处理丢弃了全部修复，请人工复核。",
              }),
            );
          return Effect.succeed("resolved");
        },
        containsWorkspaceRepair: () => Effect.succeed(true),
        repairPathsBusy: () =>
          Effect.sync(() => {
            pathChecks++;
            return waitForEdits;
          }),
        syncWorkspaceRepair: (_cwd, sync, _message, confirmed, approvedHead) => {
          syncAttempts++;
          if (gitBusy)
            return Effect.succeed({
              status: "pending" as const,
              blocker: "git_busy" as const,
              confirmationHead: approvedHead ?? "base",
              message: "index locked",
            });
          if (confirmed) confirmedHeads.push(approvedHead);
          if (movedHead && approvedHead !== movedHead)
            return Effect.succeed({
              status: "pending" as const,
              message: "the branch moved",
              confirmationHead: movedHead,
              requiresConfirmation: true,
            });
          if (sync.repair === "repair" && (sync.branch === "main" || holdResolver))
            return Effect.succeed({
              status: "pending" as const,
              message: "conflict",
              conflict: { head: "main-head", start: "candidate", paths: ["file"] },
            });
          if (sync.branch === "feature" && waitForEdits)
            return Effect.succeed({
              status: "pending" as const,
              message: "waiting",
              waitingOn: { head: "base", tree: "tree", approved: false },
            });
          if (sync.branch === "feature" && !waitForEdits)
            return Effect.succeed({
              status: "committed" as const,
              message: "resumed",
              confirmationHead: approvedHead ?? "base",
            });
          return Effect.succeed(
            confirmed
              ? {
                  status: "committed" as const,
                  message: "committed",
                  confirmationHead: approvedHead ?? "main-head",
                }
              : {
                  status: "pending" as const,
                  message: "main requires confirmation",
                  confirmationHead: "main-head",
                  requiresConfirmation: true,
                },
          );
        },
      }),
      Layer.mock(ThreadIssueService.ThreadIssueService)({
        link: () => Effect.succeed({ alreadyLinked: false }),
      }),
      Layer.mock(ThreadLaunchService.ThreadLaunchService)({
        launch: (input) => {
          startedTitles.push(input.title);
          if (input.initialMessage) startedMessages.push(input.initialMessage);
          const quietKey = input.initialMessage?.context?.issueAutomation?.issueKey;
          if (quietKey?.startsWith("#quiet-") && input.initialMessage) {
            const id = ThreadId.make(quietKey);
            const run = {
              ...makeRun(RunId.make(quietKey), input.initialMessage.messageId!, "completed"),
              threadId: id,
            };
            quietRuns.set(id, run);
            return Effect.gen(function* () {
              if (quietRuns.size === 3) yield* Deferred.succeed(threeStarted, undefined);
              if (quietRuns.size === 4) yield* Deferred.succeed(fourthStarted, undefined);
              return {
                threadId: id,
                projection: { ...baseProjection, runs: [run] },
                resumed: false,
              };
            });
          }
          if (
            input.initialMessage?.context?.issueAutomation?.issueKey === "#2846" &&
            input.workspaceStrategy?.type === "worktree"
          ) {
            failedModelRun = makeRun(
              RunId.make("capacity-failure"),
              input.initialMessage.messageId!,
              "failed",
            );
            return Effect.succeed({
              threadId,
              projection: { ...projection(), runs: [failedModelRun] },
              resumed: false,
            });
          }
          if (input.initialMessage?.context?.issueAutomation?.issueKey === "#2846") {
            const run = makeRun(timeoutRunId, input.initialMessage.messageId!, "running");
            return Effect.succeed({
              threadId,
              projection: { ...projection(), runs: [run] },
              resumed: false,
            });
          }
          if (
            input.workspaceStrategy?.type === "worktree" &&
            input.workspaceStrategy.baseRef === "candidate"
          ) {
            resolutionBranch = input.workspaceStrategy.branch!;
            resolutionMessageId = input.initialMessage!.messageId!;
            expect(input.initialMessage!.text).toContain('["file"]');
            return Effect.succeed({
              threadId: resolutionId,
              projection: resolutionProjection(),
              resumed: false,
            });
          }
          if (
            input.workspaceStrategy?.type === "existing_worktree" &&
            input.initialMessage?.context?.issueAutomation?.issueKey === "#2866"
          ) {
            expect(input.initialMessage.text).toContain("git diff base repair --");
            reviewChangedCandidate = true;
            repairMessageId = input.initialMessage.messageId!;
            return Effect.succeed({
              threadId: repairThreadId,
              projection: repairProjection(),
              resumed: false,
            });
          }
          if (input.workspaceStrategy?.type === "worktree") {
            if (input.initialMessage?.context?.issueAutomation?.issueKey === "#2849")
              expect(input.initialMessage?.text).toContain("New diagnosis");
            expect(input.initialMessage?.context?.issueAutomation?.mode).toBe("repair");
            expect(input.workspaceStrategy).toMatchObject({
              baseRef: "base",
              startFromOrigin: false,
            });
            repairMessageId = input.initialMessage!.messageId!;
            repairBranch = input.workspaceStrategy.branch!;
            return Effect.succeed({
              threadId: repairThreadId,
              projection: repairProjection(),
              resumed: false,
            });
          }
          if (
            input.initialMessage?.context?.issueAutomation?.issueKey ===
            (testRulePause ? "#2851" : "#2849")
          ) {
            expect(input.threadId).toMatch(/^thread:issue-diagnosis:/);
            expect(input.runtimeMode).toBe("approval-required");
            runs.push(makeRun(oldRunId, input.initialMessage.messageId!, "running"));
            return Effect.succeed({ threadId, projection: projection(), resumed: false });
          }
          return Effect.fail(
            new ThreadLaunchService.ThreadLaunchError({
              operation: "dispatch-message",
              commandId: input.commandId,
              projectId: input.projectId,
              cause: "provider unavailable",
            }),
          );
        },
      }),
      Layer.mock(ThreadManagementService.ThreadManagementService)({
        getThreadProjection: (id) => {
          const quiet = quietRuns.get(id);
          if (quiet)
            return Effect.succeed({
              ...baseProjection,
              thread: { ...baseProjection.thread, id },
              turnItems: [
                {
                  ...finalItem(quiet.id, id),
                  phase:
                    quiet.id === "#quiet-progress-only"
                      ? ("commentary" as const)
                      : ("final_answer" as const),
                },
              ],
              runs: [quiet],
              messages: [{ ...reply(quiet.id, "Quiet final"), threadId: id }],
            });
          if (id === missingThreadId) {
            return Effect.fail(
              new OrchestratorProjectionError({
                threadId: id,
                cause: new ProjectionStoreThreadNotFoundError({ threadId: id }),
              }),
            );
          }
          if (id === deletedThreadId) {
            return Effect.sync(() => ({
              ...baseProjection,
              thread: { ...baseProjection.thread, id, deletedAt: at },
              runs: [
                {
                  ...makeRun(oldRunId, MessageId.make("retained-message"), "cancelled"),
                  threadId: id,
                },
              ],
            }));
          }
          return Effect.sync(() =>
            id === resolutionId
              ? resolutionProjection()
              : id === repairThreadId
                ? repairProjection()
                : projection(),
          );
        },
        interruptThread: (input) =>
          Effect.gen(function* () {
            expect(input).toMatchObject({ threadId, runId: oldRunId });
            yield* Deferred.succeed(testRulePause ? pauseRequested : stopRequested, undefined);
            return {
              type: "interrupt_requested" as const,
              run: runs[0]!,
              dispatch: { sequence: 1, storedEvents: [] },
            };
          }),
        waitForThread: (input) =>
          Effect.gen(function* () {
            if (input.threadId === deletedThreadId) {
              return yield* new ThreadManagementService.ThreadManagementThreadNotFoundError({
                projectId: input.projectId,
                threadId: input.threadId,
              });
            }
            if (failedModelRun && input.runId === failedModelRun.id)
              return {
                threadId,
                run: failedModelRun,
                resultRun: makeRun(
                  RunId.make("unrelated"),
                  MessageId.make("unrelated"),
                  "completed",
                ),
                timedOut: false,
              };
            if (input.runId === timeoutRunId) return { threadId, run: null, timedOut: true };
            const quiet = quietRuns.get(input.threadId);
            if (quiet) {
              if (quiet.id.startsWith("#quiet-ask-")) {
                yield* input.onUserInputPending!(Effect.succeed(true));
                pendingInputs.add(quiet.id);
                if (pendingInputs.size === 3) yield* Deferred.succeed(threeQuestions, undefined);
                yield* Deferred.await(answerQuestions);
                yield* input.onUserInputResumed!();
                return { threadId: input.threadId, run: quiet, timedOut: false };
              }
              if (quiet.id === "#quiet-fourth")
                yield* Deferred.succeed(otherRuleStarted, undefined);
              if (quietTracking.size < 3 && !quietTracking.has(quiet.id)) {
                yield* Deferred.await(threeStarted);
                quietTracking.add(quiet.id);
                return {
                  threadId: input.threadId,
                  run: { ...quiet, status: "running" as const },
                  timedOut: true,
                };
              }
              if (quietTracking.has(quiet.id)) yield* Deferred.await(releaseQuiet);
              return { threadId: input.threadId, run: quiet, timedOut: false };
            }
            if (input.threadId === resolutionId && holdResolver) {
              yield* Deferred.succeed(resolverWaiting, undefined);
              yield* Deferred.await(releaseResolver);
            }
            if (input.threadId === resolutionId)
              return {
                threadId: resolutionId,
                run: resolutionProjection().runs[0]!,
                timedOut: false,
              };
            if (input.threadId === repairThreadId) {
              expect(input.runId).toBe(repairRunId);
              if (!repairWaitTimedOut) {
                repairWaitTimedOut = true;
                return {
                  threadId: repairThreadId,
                  run: { ...repairRun(), status: "running" as const },
                  timedOut: true,
                };
              }
              yield* input.onUserInputPending!(Effect.succeed(true));
              yield* Deferred.succeed(repairWaiting, undefined);
              yield* Deferred.await(answerRepair);
              return { threadId: repairThreadId, run: repairRun(), timedOut: false };
            }
            expect(input.threadId).toBe(threadId);
            if (input.runId === oldRunId && input.untilDelegatedWorkSettled) {
              yield* Deferred.succeed(testRulePause ? pauseRunWaiting : runWaiting, undefined);
              return yield* Effect.never;
            }
            if (input.runId === oldRunId) {
              yield* Deferred.await(testRulePause ? confirmPause : confirmStop);
              runs[0] = { ...runs[0]!, status: "interrupted", completedAt: at };
              return { threadId, run: runs[0], timedOut: false };
            }
            expect(input.runId).toBe(newRunId);
            return { threadId, run: runs[1]!, resultRun: runs[0]!, timedOut: false };
          }),
        dispatch: (command) =>
          Effect.sync(() => {
            if (command.type !== "message.dispatch") throw new Error("Expected continuation");
            expect(command).toMatchObject({ threadId, manualContinuationOfRunId: oldRunId });
            expect(command.freshContext).toBeUndefined();
            runs.push(makeRun(newRunId, command.messageId, "completed"));
            return { sequence: 2, storedEvents: [] };
          }),
        sendToThread: (input) =>
          Effect.sync(() => {
            expect(input).toMatchObject({
              threadId,
              freshContext: true,
              text: expect.stringContaining("~/.codex/AGENTS.md"),
              context: { issueAutomation: { attemptNumber: 2 } },
            });
            const run = makeRun(newRunId, input.messageId, "completed");
            runs.push(run);
            const message = {
              ...reply(run.id, input.text),
              id: input.messageId,
              role: "user" as const,
            };
            return {
              dispatch: { sequence: 2, storedEvents: [] },
              projection: projection(),
              message,
              run,
              turnItem: null,
              delivery: "started" as const,
            };
          }),
      }),
      FetchHttpClient.layer.pipe(
        Layer.provide(
          Layer.succeed(FetchHttpClient.Fetch, async (url, init) => {
            outbound.push({ url: String(url), body: JSON.parse(String(init?.body)) });
            return Response.json({ code: outbound.length === 1 ? 0 : 9499 });
          }),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const service = yield* IssueAutomationService.IssueAutomationService;
      const repository = yield* IssueAutomationRepository.IssueAutomationRepository;
      const connector = {
        id: IssueAutomationConnectorId.make("example-connector"),
        platform,
        name: "ZenTao",
        baseUrl,
        mcpUrl: "https://mcp.example.com/zentao/mcp",
        writeActions: ["comment", "resolve"],
        status: "connected",
        viewerName: null,
        serverVersion: null,
        statusDetail: null,
        scopes: [scope],
        updatedAt: DateTime.formatIso(at),
      } satisfies IssueAutomationConnector;
      yield* repository.upsertConnector(connector);
      const input = {
        connectorId: connector.id,
        name: scope.name,
        enabled: false,
        scopeId: scope.id,
        scopeName: scope.name,
        repositories: {
          primaryProjectId: project.id,
          linkedProjectIds: [],
          moduleMappings: [],
        },
        models: {
          primaryModel: { instanceId: ProviderInstanceId.make("codex"), model: "example" },
          triageModel: null,
          highSeverityModel: null,
          reviewModel: null,
          fallbackModel: null,
        },
        filter: {
          browseType: "unresolved",
          onlyUnconfirmed: false,
          assignedToAccount: null,
          maxSeverity: null,
          keyword: null,
          pollIntervalMinutes: 5,
          maxConcurrency: 1,
        },
        policy: {
          actionMode: "diagnose_only",
          autoWriteComment: false,
          baseBranch: null,
          customPromptInstructions: null,
        },
      } satisfies IssueAutomationSaveProfileInput;
      const rule = yield* service.saveProfile(input);
      expect(rule.feishuNotification).toEqual({ enabled: false, hasWebhook: false });
      const scanRule = yield* service.saveProfile({
        ...input,
        filter: {
          ...input.filter,
          browseType: "all",
          keyword: "体重",
          onlyUnconfirmed: true,
          assignedToAccount: " chen ",
          maxSeverity: 2,
        },
      });
      const firstPage = yield* service.scanProfileIssues({ profileId: scanRule.id });
      expect(firstPage.issues.map((issue) => issue.key)).toEqual(
        Array.from({ length: 25 }, (_, index) => String(3000 + index)),
      );
      expect(firstPage.hasNextPage).toBe(true);
      const lastPage = yield* service.scanProfileIssues({ profileId: scanRule.id, page: 2 });
      expect(lastPage.issues.map((issue) => issue.key)).toEqual(["3025"]);
      expect(lastPage.hasNextPage).toBe(false);
      const afterScan = yield* service.getState;
      expect(afterScan.tasks).toEqual([]);
      expect(
        afterScan.profiles.find((profile) => profile.id === scanRule.id)?.lastPolledAt,
      ).toBeNull();
      yield* service.deleteProfile({ profileId: scanRule.id });
      const missing = yield* service
        .saveProfile({
          ...input,
          id: rule.id,
          feishuNotification: { enabled: true },
        })
        .pipe(Effect.flip);
      expect(missing.operation).toBe("saveProfile");

      const enable = { ...input, id: rule.id, feishuNotification: { enabled: true } };
      const configured = yield* service.saveProfile({
        ...enable,
        feishuNotification: { enabled: true, webhook: Redacted.make(webhook) },
      });
      expect(configured.feishuNotification).toEqual({ enabled: true, hasWebhook: true });
      expect(JSON.stringify(configured)).not.toMatch(/test-webhook|feishuWebhookSecretId/);
      const reopened = (yield* service.getState).profiles.find((profile) => profile.id === rule.id);
      expect(reopened?.feishuNotification).toEqual({ enabled: true, hasWebhook: true });
      expect(JSON.stringify(reopened)).not.toMatch(/test-webhook|feishuWebhookSecretId/);

      const snapshots = yield* Stream.toQueue(service.subscribe, { capacity: "unbounded" });
      yield* Queue.take(snapshots);
      const whenSettled = (taskId?: IssueAutomationTaskId) =>
        Stream.fromQueue(snapshots).pipe(
          Stream.filter(
            (snapshot) =>
              snapshot.activeRunCount === 0 &&
              snapshot.tasks.some(
                (task) => (!taskId || task.id === taskId) && task.completedAt !== null,
              ),
          ),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
        );

      yield* service.saveProfile({
        ...enable,
        models: { ...input.models, fallbackModel: { instanceId, model: "backup" } },
      });
      const originalDetail = detail;
      detail = { ...detail, status: "active" };
      const poll = yield* service.triggerPoll({ profileId: rule.id }).pipe(Effect.forkChild);
      yield* Deferred.await(pollStarted);
      yield* service.saveProfile({ ...enable, feishuNotification: { enabled: false } });
      yield* Deferred.succeed(finishPoll, undefined);
      expect((yield* Fiber.join(poll)).enqueuedCount).toBe(1);
      const afterPoll = yield* whenSettled();
      expect(startedTitles.at(-1)).toBe(`[自动诊断] ${detail.displayKey} ${detail.title}`);
      expect(afterPoll.profiles[0]?.feishuNotification).toEqual({
        enabled: false,
        hasWebhook: true,
      });
      expect(outbound).toEqual([]);

      expect(afterPoll.tasks[0]).toMatchObject({
        stage: "failed",
        lastError: "waitForModelResult: 连续 25 分钟未检测到任务进展",
      });
      const pollAgain = service.triggerPoll({ profileId: rule.id });
      expect((yield* pollAgain).enqueuedCount).toBe(0);
      const first = { ...afterPoll.tasks[0]!, completedAt: "2026-11-24T01:00:00.000Z" };
      detail = { ...detail, updatedAt: "2026-11-25T00:00:00.000Z" };
      for (const stage of ["failed", "cancelled", "needs_human"] as const) {
        yield* repository.upsertTask({
          ...first,
          stage,
          lastError: stage === "failed" ? providerError : null,
        });
        expect((yield* pollAgain).enqueuedCount, stage).toBe(0);
      }
      yield* repository.upsertTask({ ...first, stage: "completed", lastError: null });
      const readsBeforeEdit = detailReads;
      expect((yield* pollAgain).enqueuedCount).toBe(0);
      expect((yield* pollAgain).enqueuedCount).toBe(0);
      expect(detailReads - readsBeforeEdit).toBe(1);
      yield* repository.upsertTask({
        ...first,
        stage: "completed",
        lastError: null,
        remoteUpdatedMarker: "2026-11-24 08:00:00",
      });
      detail = { ...detail, reactivatedAt: "2026-11-24 08:30:00" };
      expect((yield* pollAgain).enqueuedCount).toBe(0);
      expect(startedMessages).toHaveLength(1);
      yield* service.saveProfile({
        ...enable,
        policy: { ...input.policy, actionMode: "fix_worktree_review" },
        feishuNotification: { enabled: false },
      });
      const comment = {
        id: "1",
        actor: "bot",
        action: "commented",
        createdAt: first.remoteUpdatedMarker!,
        body: "[T3-Auto-Analysis]",
      };
      detail = {
        ...detail,
        updatedAt: "2026-11-25T00:01:00.000Z",
        reactivatedAt: detail.updatedAt,
        comments: [{ ...comment, createdAt: detail.updatedAt }],
      };
      yield* repository.upsertTask({
        ...first,
        stage: "completed",
        lastError: null,
        commentSyncedAt: first.completedAt,
      });
      expect((yield* pollAgain).enqueuedCount).toBe(0);
      detail = { ...detail, comments: [comment] };
      yield* repository.upsertTask({
        ...first,
        stage: "completed",
        lastError: null,
        completedAt: null,
        remoteUpdatedMarker: "0000-00-00 00:00:00",
      });
      const polls = yield* Effect.all([pollAgain, pollAgain], { concurrency: "unbounded" });
      expect(polls.map((result) => result.enqueuedCount).sort()).toEqual([0, 1]);
      const [updatedTask] = yield* repository.listIssueTasks(
        connector.id,
        detail.key,
        scope.id,
        afterPoll.tasks[0]!.execution!.instanceKey,
      );
      const afterRepair = yield* whenSettled(updatedTask!.id);
      expect(startedTitles.at(-1)).toBe(`[自动修复] ${detail.displayKey} ${detail.title}`);
      const repairAttempt = afterRepair.tasks.find((task) => task.id === updatedTask!.id)!;
      expect(repairAttempt.stage).toBe("failed");
      expect((yield* pollAgain).enqueuedCount).toBe(0);
      yield* repository.upsertTask({
        ...repairAttempt,
        stage: "completed",
        lastError: null,
        completedAt: "2026-11-25T01:00:00.000Z",
      });
      detail = { ...detail, updatedAt: "2026-11-26T00:00:00.000Z" };
      expect((yield* pollAgain).enqueuedCount).toBe(0);
      detail = originalDetail;

      yield* service.saveProfile(enable);
      const run = (issueKey: string) =>
        service
          .analyzeIssues({
            connectorId: connector.id,
            scopeId: scope.id,
            scopeName: "Client-supplied name",
            issueKeys: [issueKey],
          })
          .pipe(Effect.map(({ tasks }) => tasks[0]!.id));
      yield* whenSettled(yield* run("2846"));
      expect(startedTitles.at(-1)).toBe(`[手动诊断] ${detail.displayKey} ${detail.title}`);
      expect(startedMessages.at(-1)).toMatchObject({
        text: expect.stringContaining(detail.stepsMarkdown),
        context: {
          issueAutomation: {
            mode: "diagnose",
            scopeName: scope.name,
            moduleName: null,
            platform,
            issueKey: detail.displayKey,
            issueUrl: detail.url,
          },
        },
      });
      expect(outbound).toEqual([
        {
          url: webhook,
          body: {
            msg_type: "post",
            content: {
              post: {
                zh_cn: {
                  title: "T3 Code · 禅道问题自动分析",
                  content: [
                    [{ tag: "text", text: "任务状态：诊断失败" }],
                    [
                      { tag: "text", text: "禅道 Bug：" },
                      { tag: "a", text: "#2846 体重记录未刷新", href: detail.url },
                    ],
                    [{ tag: "text", text: "Bug 状态：已解决" }],
                    [{ tag: "text", text: "项目名：好轻 App" }],
                    [{ tag: "text", text: "负责人：陈晓" }],
                  ],
                },
              },
            },
          },
        },
      ]);

      const repairFailure = yield* service.analyzeIssues({
        connectorId: connector.id,
        scopeId: scope.id,
        scopeName: scope.name,
        issueKeys: [detail.key],
        overridePolicy: { ...input.policy, actionMode: "fix_worktree_review" },
      });
      const failedRepairId = repairFailure.tasks[0]!.id;
      const failed = yield* whenSettled(failedRepairId);
      expect(startedTitles.at(-1)).toBe(`[手动修复] ${detail.displayKey} ${detail.title}`);
      expect(failed.tasks.find((task) => task.id === failedRepairId)?.lastError).toContain(
        providerError,
      );
      expect(JSON.stringify(outbound.at(-1)?.body)).toContain(
        "任务状态：修复任务失败：模型容量不足",
      );
      outbound.pop();

      const rejectedId = yield* run("2848");
      const afterRejection = yield* whenSettled(rejectedId);
      const rejectedTask = afterRejection.tasks.find((task) => task.id === rejectedId);
      expect(rejectedTask?.stage).toBe("failed");
      expect(rejectedTask?.steps.at(-1)?.message).toContain("飞书通知发送失败");

      const cancelled = yield* run("2847");
      yield* Deferred.await(cancellableTaskStarted);
      yield* service.cancelTask({ taskId: cancelled });
      const afterCancel = yield* whenSettled(cancelled);
      const cancelledTask = afterCancel.tasks.find((task) => task.id === cancelled);
      expect(cancelledTask?.stage).toBe("cancelled");
      expect(cancelledTask?.steps.map((step) => step.stage)).toContain("cancelling");
      expect(outbound).toHaveLength(2);

      const diagnosticPolicy = { ...input.policy, autoWriteComment: true };
      yield* service.saveProfile({
        ...enable,
        policy: diagnosticPolicy,
        feishuNotification: { enabled: false },
      });
      const running = yield* run("2849");
      yield* Deferred.await(runWaiting);
      const stop = yield* service.cancelTask({ taskId: running }).pipe(Effect.forkChild);
      yield* Deferred.await(stopRequested);
      expect((yield* service.getState).tasks.find((task) => task.id === running)).toMatchObject({
        stage: "cancelling",
        primaryThreadId: threadId,
        primaryRunId: oldRunId,
        completedAt: null,
      });
      const retry = service.analyzeIssues({
        connectorId: connector.id,
        scopeId: scope.id,
        scopeName: scope.name,
        issueKeys: ["2849"],
        retryTaskId: running,
      });
      expect((yield* Effect.result(retry))._tag).toBe("Failure");
      yield* Deferred.succeed(confirmStop, undefined);
      yield* Fiber.join(stop);
      oldPermissions = true;
      expect((yield* Effect.result(retry))._tag).toBe("Failure");
      oldPermissions = false;
      const restarted = (yield* retry).tasks[0]!;
      const final = yield* whenSettled(restarted.id);
      expect(final.tasks.find((task) => task.id === running)).toMatchObject({
        stage: "cancelled",
        primaryRunId: oldRunId,
      });
      expect(final.tasks.find((task) => task.id === restarted.id)).toMatchObject({
        stage: "completed",
        primaryThreadId: threadId,
        primaryRunId: newRunId,
        diagnosisReport,
      });
      const pendingReview = {
        ...final.tasks.find((task) => task.id === restarted.id)!,
        issueKey: "review-evidence",
        id: IssueAutomationTaskId.make("review-evidence"),
        stage: "needs_human" as const,
        primaryRunId: oldRunId,
        diagnosisReport: "原诊断报告",
        commentSyncedAt: null,
      };
      yield* repository.upsertTask(pendingReview);
      const followUp = (messageId: MessageId) =>
        service.reviewTask({
          taskId: pendingReview.id,
          updatedAt: pendingReview.updatedAt,
          action: { kind: "continue", messageId },
        });
      expect((yield* Effect.result(followUp(runs[0]!.userMessageId)))._tag).toBe("Failure");
      const newerAttempt = {
        ...pendingReview,
        id: IssueAutomationTaskId.make("newer-review"),
        createdAt: "2027-01-01T00:00:00.000Z",
        stage: "completed" as const,
      };
      yield* repository.upsertTask(newerAttempt);
      expect((yield* Effect.result(followUp(runs[1]!.userMessageId)))._tag).toBe("Failure");
      yield* repository.upsertTask({ ...newerAttempt, primaryThreadId: null });
      yield* followUp(runs[1]!.userMessageId);
      const finished = yield* Stream.fromQueue(snapshots).pipe(
        Stream.map((state) => state.tasks.find((t) => t.id === pendingReview.id)),
        Stream.filter((t) => t?.primaryRunId === newRunId && t.completedAt !== null),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );
      expect(finished).toMatchObject({
        stage: "needs_human",
        diagnosisReport,
        commentSyncedAt: null,
      });
      expect(finished?.steps.at(-1)?.message).toContain("待补证");
      const finish = {
        taskId: pendingReview.id,
        updatedAt: finished!.updatedAt,
        action: { kind: "complete" as const },
      };
      yield* service.reviewTask(finish);
      expect(yield* repository.getTask(pendingReview.id)).toMatchObject({
        stage: "completed",
        commentSyncedAt: null,
        stateSyncedAt: null,
      });
      expect(
        (yield* Effect.result(service.reviewTask({ ...finish, action: { kind: "stop" } })))._tag,
      ).toBe("Failure");
      latestAnswer = [
        "```t3-evidence",
        JSON.stringify({
          observations: [],
          location: "records.ts",
          cause: "missing refresh",
          reproduction: "",
          failureSignal: "",
          normal: "",
          blocked: "",
        }),
        "```",
        diagnosisReport,
      ].join("\n");
      const verified = {
        ...pendingReview,
        id: IssueAutomationTaskId.make("verified-report"),
        issueKey: "verified-report",
        steps: [],
      };
      yield* repository.upsertTask(verified);
      yield* service.reviewTask({
        taskId: verified.id,
        updatedAt: verified.updatedAt,
        action: { kind: "continue", messageId: runs[1]!.userMessageId },
      });
      const verifiedState = yield* whenSettled(verified.id);
      expect(verifiedState.tasks.find((task) => task.id === verified.id)).toMatchObject({
        stage: "completed",
        diagnosisReport: latestAnswer,
        commentSyncedAt: null,
        stateSyncedAt: null,
      });
      latestAnswer = diagnosisReport;
      const stopId = IssueAutomationTaskId.make("stop-history");
      yield* repository.upsertTask({ ...pendingReview, id: stopId, primaryThreadId: null });
      yield* service.reviewTask({
        taskId: stopId,
        updatedAt: pendingReview.updatedAt,
        action: { kind: "stop" },
      });
      expect((yield* repository.getTask(stopId))?.stage).toBe("cancelled");
      const diagnosisComment = [
        "问题原因：保存记录后，列表仍显示旧数据。",
        "解决方案：建议在保存成功后刷新列表。",
        "",
        "[T3-Auto-Analysis]",
        "Generated by ym-dev-zenbug AI Agent Skill",
      ].join("\n");
      expect(writeBacks).toEqual([
        { kind: "comment", issueKey: "2849", comment: diagnosisComment },
      ]);
      const resync = (comment: string) =>
        service.writeBack({
          connectorId: connector.id,
          action: { kind: "comment", issueKey: "2849", taskId: restarted.id, comment },
        });
      yield* resync(diagnosisReport);
      expect(writeBacks.at(-1)).toMatchObject({ comment: diagnosisComment });
      yield* resync("测试同事已补充复现步骤。");
      expect(writeBacks.at(-1)).toMatchObject({ comment: "测试同事已补充复现步骤。" });
      writeBacks.length = 0;
      expect(
        startedMessages.filter((message) => message.context?.issueAutomation?.issueKey === "#2849"),
      ).toHaveLength(1);

      const repairInput = {
        connectorId: connector.id,
        scopeId: scope.id,
        scopeName: scope.name,
        issueKeys: ["2849"],
        repairFromTaskId: restarted.id,
      };
      yield* service.saveProfile({ ...enable, policy: diagnosticPolicy });
      const denied = yield* Effect.result(service.analyzeIssues(repairInput, false));
      expect(denied._tag === "Failure" && denied.failure.detail).toContain("权限");
      const repair = (yield* service.analyzeIssues(repairInput)).tasks[0]!;
      expect(repair).toMatchObject({
        issueKey: "2849",
        actionMode: "fix_worktree_review",
        repairOfTaskId: restarted.id,
      });
      expect((yield* Effect.result(service.analyzeIssues(repairInput)))._tag).toBe("Failure");
      yield* Deferred.await(repairWaiting);
      expect(yield* repository.getTask(repair.id)).toMatchObject({
        stage: "diagnosing",
        completedAt: null,
        primaryThreadId: repairThreadId,
      });
      expect(JSON.stringify(outbound.at(-1)?.body)).toContain("任务状态：修复任务待输入");
      expect(writeBacks).toEqual([]);
      yield* Deferred.succeed(answerRepair, undefined);
      const reviewed = yield* whenSettled(repair.id);
      const repairPrompt = startedMessages.find(
        (message) =>
          message.context?.issueAutomation?.mode === "repair" &&
          message.context.issueAutomation.issueKey === "#2849",
      )?.text;
      expect(repairPrompt).toContain("New diagnosis");
      expect(repairPrompt).not.toContain("请先定位根本原因");
      expect(repairPrompt).not.toContain("## 问题根因分析");
      expect(reviewed.tasks.find((task) => task.id === repair.id)).toMatchObject({
        stage: "needs_human",
        primaryThreadId: repairThreadId,
        diagnosisReport: repairReport,
        workspaceSync: {
          status: "pending",
          base: "main-head",
          repair: "resolved",
          resolutionThreadId: resolutionId,
        },
      });
      const sync = (writeComment: boolean, resolvedBuild?: string) =>
        service.writeBack({
          connectorId: connector.id,
          action: {
            kind: "sync_repair",
            taskId: repair.id,
            writeComment,
            ...(resolvedBuild === undefined ? {} : { resolvedBuild }),
          },
        });
      expect((yield* Effect.result(sync(true)))._tag).toBe("Failure");
      expect(writeBacks).toEqual([]);
      expect(
        (yield* Effect.result(service.confirmRepair({ intent: "confirm", taskId: repair.id })))
          ._tag,
      ).toBe("Failure");
      expect(
        (yield* Effect.result(
          service.confirmRepair({
            intent: "confirm",
            taskId: repair.id,
            workspaceBranch: "main",
            repairCommit: "repair",
            targetHead: "main-head",
          }),
        ))._tag,
      ).toBe("Failure");
      const confirmTarget = (targetHead: string) =>
        service.confirmRepair({
          intent: "confirm",
          taskId: repair.id,
          workspaceBranch: "main",
          repairCommit: "resolved",
          targetHead,
        });
      movedHead = "next-main-tip";
      yield* confirmTarget("main-head");
      expect(confirmedHeads.at(-1)).toBe("main-head");
      expect((yield* repository.getTask(repair.id))?.workspaceSync).toMatchObject({
        status: "pending",
        confirmationHead: movedHead,
      });
      const beforeStaleClick = confirmedHeads.length;
      expect((yield* Effect.result(confirmTarget("main-head")))._tag).toBe("Failure");
      expect(confirmedHeads).toHaveLength(beforeStaleClick);
      expect(writeBacks).toEqual([]);
      yield* confirmTarget(movedHead);
      expect(confirmedHeads.at(-1)).toBe(movedHead);
      expect((yield* repository.getTask(repair.id))?.workspaceSync?.confirmationHead).toBe(
        movedHead,
      );
      movedHead = undefined;
      expect((yield* Effect.result(sync(false)))._tag).toBe("Failure");
      expect((yield* Effect.result(sync(false, "unknown")))._tag).toBe("Failure");
      expect(writeBacks).toEqual([]);
      yield* repository.upsertConnector({ ...connector, mcpUrl: "https://other.example.test/mcp" });
      expect((yield* Effect.result(sync(true)))._tag).toBe("Failure");
      expect((yield* Effect.result(sync(true, "7")))._tag).toBe("Failure");
      expect(writeBacks).toHaveLength(0);
      yield* repository.upsertConnector(connector);
      yield* sync(true);
      yield* sync(true);
      expect(writeBacks).toEqual([
        {
          kind: "comment",
          issueKey: "2849",
          comment: [
            "问题原因：保存记录后，列表仍显示旧数据。",
            "解决方案：保存成功后会刷新列表。",
            "",
            "[T3-Auto-Analysis]",
            "Generated by ym-dev-zenbug AI Agent Skill",
          ].join("\n"),
        },
      ]);
      yield* sync(false, "7");
      expect(writeBacks[1]).toEqual({
        kind: "resolve",
        issueKey: "2849",
        resolution: "fixed",
        resolvedBuild: "7",
      });
      const persisted = yield* service.getState;
      expect(persisted.tasks.find((task) => task.id === repair.id)).toMatchObject({
        stage: "completed",
        issueStatus: "resolved",
        repairConfirmedAt: expect.any(String),
        commentSyncedAt: expect.any(String),
        stateSyncedAt: expect.any(String),
      });
      expect(persisted.profiles.find((profile) => profile.id === rule.id)?.policy).toEqual(
        diagnosticPolicy,
      );

      const waitingId = IssueAutomationTaskId.make("waiting-workspace");
      const {
        repairOfTaskId: _source,
        repairConfirmedAt: _confirmed,
        ...ordinary
      } = (yield* repository.getTask(repair.id))!;
      const replayId = IssueAutomationTaskId.make("approved-workspace-replay");
      const replay = (
        targetHead: string,
        repairCommit: string,
        intent: "confirm" | "retry" = "confirm",
      ) =>
        service.confirmRepair({
          intent,
          taskId: replayId,
          workspaceBranch: "main",
          targetHead,
          repairCommit,
        });
      const replayTask = { ...ordinary, id: replayId, stage: "needs_human" as const };
      const replaySync = { branch: "main", base: "A", repair: "resolved" };
      movedHead = "B";
      yield* repository.upsertTask({
        ...replayTask,
        workspaceSync: {
          ...replaySync,
          status: "pending",
          waitingOn: { head: movedHead, tree: "tree", approved: false },
        },
      });
      yield* service.confirmRepair({
        intent: "confirm",
        taskId: replayId,
        workspaceBranch: "main",
      });
      expect(confirmedHeads.at(-1)).toBe("A");
      expect(yield* repository.getTask(replayId)).toMatchObject({
        stage: "needs_human",
        workspaceSync: { confirmationHead: movedHead, status: "pending" },
      });
      yield* repository.upsertTask({
        ...replayTask,
        workspaceSync: {
          ...replaySync,
          status: "pending",
          confirmationHead: movedHead,
          requiresConfirmation: true,
          previewTree: "merged-tree",
        },
      });
      gitBusy = true;
      yield* replay(movedHead, "resolved");
      expect((yield* repository.getTask(replayId))?.workspaceSync).toMatchObject({
        previewTree: "merged-tree",
        waitingOn: { head: movedHead, tree: "merged-tree", approved: true },
      });
      for (let n = 0; n < 4; n++) yield* TestClock.adjust("30 seconds");
      expect((yield* repository.getTask(replayId))?.workspaceSync).toMatchObject({
        blocker: "git_error",
        previewTree: "merged-tree",
        retryApproval: { head: movedHead, repair: "resolved", branch: "main" },
      });
      gitBusy = false;
      yield* replay(movedHead, "resolved", "retry");
      expect((yield* repository.getTask(replayId))?.stage).toBe("completed");
      movedHead = undefined;
      const confirmations = confirmedHeads.length;
      yield* repository.upsertTask({
        ...replayTask,
        workspaceSync: {
          ...replaySync,
          status: "pending",
          blocker: "git_error",
          confirmationHead: "main-head",
        },
      });
      yield* replay("main-head", "resolved", "retry");
      expect((yield* Effect.result(replay("main-head", "resolved", "retry")))._tag).toBe("Failure");
      expect(confirmedHeads).toHaveLength(confirmations);
      expect((yield* repository.getTask(replayId))?.workspaceSync).toMatchObject({
        status: "pending",
        requiresConfirmation: true,
        confirmationHead: "main-head",
      });
      yield* repository.upsertTask({
        ...replayTask,
        workspaceSync: {
          ...replaySync,
          status: "pending",
          waitingOn: { head: "C", tree: "tree", approved: true },
        },
      });
      const beforeReplay = confirmedHeads.length;
      expect((yield* Effect.result(replay("A", "resolved")))._tag).toBe("Failure");
      expect(confirmedHeads).toHaveLength(beforeReplay);
      yield* repository.upsertTask({
        ...replayTask,
        workspaceSync: {
          ...replaySync,
          status: "committed",
          confirmationHead: "C",
        },
      });
      expect((yield* Effect.result(replay("C", "superseded")))._tag).toBe("Failure");
      expect((yield* Effect.result(replay("A", "resolved")))._tag).toBe("Failure");
      expect((yield* repository.getTask(replayId))?.stage).toBe("needs_human");
      yield* replay("C", "resolved");
      expect((yield* repository.getTask(replayId))?.stage).toBe("completed");
      yield* repository.upsertTask({
        ...replayTask,
        workspaceSync: { ...replaySync, status: "committed" },
      });
      yield* replay("A", "resolved");
      expect(yield* repository.getTask(replayId)).toMatchObject({
        stage: "needs_human",
        workspaceSync: { confirmationHead: "base", status: "committed" },
      });
      yield* replay("base", "resolved");
      expect((yield* repository.getTask(replayId))?.stage).toBe("completed");

      waitForEdits = true;
      yield* repository.upsertTask({
        ...ordinary,
        id: waitingId,
        stage: "needs_human",
        workspaceSync: {
          branch: "feature",
          base: "main-head",
          repair: "resolved",
          status: "pending",
          waitingOn: { head: "base", tree: "tree", approved: false },
        },
      });
      const { workspaceSync: _noTarget, ...unpublished } = (yield* repository.getTask(repair.id))!;
      const detachedId = IssueAutomationTaskId.make("detached-repair");
      const { repairConfirmedAt: _notConfirmed, ...detached } = unpublished;
      yield* repository.upsertTask({ ...detached, id: detachedId, stage: "needs_human" });
      expect(
        (yield* Effect.result(service.confirmRepair({ intent: "confirm", taskId: detachedId })))
          ._tag,
      ).toBe("Failure");
      yield* service.cancelTask({ taskId: detachedId });
      expect((yield* repository.getTask(detachedId))?.stage).toBe("cancelled");
      const cancelledWaitId = IssueAutomationTaskId.make("cancel-waiting-workspace");
      yield* repository.upsertTask({
        ...(yield* repository.getTask(waitingId))!,
        id: cancelledWaitId,
      });
      yield* service.cancelTask({ taskId: cancelledWaitId });
      const siblingWait = IssueAutomationTaskId.make("another-waiting-workspace");
      yield* repository.upsertTask({ ...(yield* repository.getTask(waitingId))!, id: siblingWait });
      const beforeProbes = pathChecks;
      yield* TestClock.adjust("30 seconds");
      expect(pathChecks - beforeProbes).toBe(1);
      yield* service.cancelTask({ taskId: siblingWait });
      expect((yield* repository.getTask(waitingId))?.stage).toBe("needs_human");
      waitForEdits = false;
      yield* TestClock.adjust("30 seconds");
      expect((yield* repository.getTask(waitingId))?.workspaceSync).toMatchObject({
        status: "committed",
        message: "resumed",
      });
      expect((yield* repository.getTask(waitingId))?.stage).toBe("completed");
      expect((yield* repository.getTask(cancelledWaitId))?.stage).toBe("cancelled");

      const autoResolve = (key: string, writeBack = true, authorized = true) =>
        service.analyzeIssues(
          {
            connectorId: connector.id,
            scopeId: scope.id,
            scopeName: scope.name,
            issueKeys: [key],
            overridePolicy: {
              ...input.policy,
              actionMode: "auto_resolve",
              autoWriteComment: writeBack,
            },
          },
          authorized,
        );
      expect((yield* Effect.result(autoResolve("2860", true, false)))._tag).toBe("Failure");
      writeBacks.length = 0;
      const autoMain = (yield* autoResolve("2860")).tasks[0]!;
      yield* whenSettled(autoMain.id);
      expect((yield* repository.getTask(autoMain.id))?.workspaceSync).toMatchObject({
        status: "pending",
        repair: "resolved",
        resolveAfterCommit: true,
      });
      expect(writeBacks).toEqual([]);
      const confirmMain = () =>
        service.confirmRepair({
          intent: "confirm",
          taskId: autoMain.id,
          workspaceBranch: "main",
          targetHead: "main-head",
          repairCommit: "resolved",
        });
      acceptsWriteBack = false;
      expect((yield* Effect.result(confirmMain()))._tag).toBe("Failure");
      expect(yield* repository.getTask(autoMain.id)).toMatchObject({
        stage: "needs_human",
        workspaceSync: { status: "committed" },
        stateSyncedAt: null,
      });
      acceptsWriteBack = true;
      yield* repository.upsertConnector({ ...connector, baseUrl: "https://other.example.test" });
      const beforeSwap = writeBacks.length;
      expect((yield* Effect.result(confirmMain()))._tag).toBe("Failure");
      expect(writeBacks).toHaveLength(beforeSwap);
      yield* repository.upsertConnector(connector);
      const beforeReactivation = detail;
      detail = { ...detail, reactivatedAt: "2030-01-01T00:00:00Z" };
      expect((yield* Effect.result(confirmMain()))._tag).toBe("Failure");
      expect(writeBacks).toHaveLength(beforeSwap);
      detail = beforeReactivation;
      holdWriteBack = true;
      const writing = yield* confirmMain().pipe(Effect.forkChild);
      yield* Deferred.await(writeStarted);
      expect((yield* Effect.result(service.cancelTask({ taskId: autoMain.id })))._tag).toBe(
        "Failure",
      );
      expect((yield* repository.getTask(autoMain.id))?.stage).toBe("writing_back");
      expect(
        (yield* Effect.result(
          service.writeBack({
            connectorId: connector.id,
            action: {
              kind: "resolve",
              taskId: autoMain.id,
              issueKey: "2860",
              resolution: "fixed",
              resolvedBuild: "7",
            },
          }),
        ))._tag,
      ).toBe("Failure");
      yield* Deferred.succeed(releaseWrite, undefined);
      yield* Fiber.join(writing);
      holdWriteBack = false;
      yield* confirmMain();
      expect(writeBacks.map((action) => action.kind)).toEqual(["resolve", "resolve"]);
      expect(yield* repository.getTask(autoMain.id)).toMatchObject({
        stage: "completed",
        issueStatus: "resolved",
      });
      targetBranch = "feature";
      writeBacks.length = 0;
      waitForEdits = true;
      const autoWait = (yield* autoResolve("2861")).tasks[0]!;
      yield* whenSettled(autoWait.id);
      expect(writeBacks).toEqual([]);
      expect((yield* repository.getTask(autoWait.id))?.workspaceSync?.waitingOn).toBeDefined();
      waitForEdits = false;
      yield* TestClock.adjust("30 seconds");
      expect(yield* repository.getTask(autoWait.id)).toMatchObject({
        stage: "completed",
        issueStatus: "resolved",
      });
      expect(writeBacks).toMatchObject([{ kind: "resolve", issueKey: "2861" }]);
      const autoImmediate = (yield* autoResolve("2862")).tasks[0]!;
      yield* whenSettled(autoImmediate.id);
      expect(yield* repository.getTask(autoImmediate.id)).toMatchObject({
        stage: "completed",
        workspaceSync: { status: "committed" },
        issueStatus: "resolved",
      });
      expect(writeBacks.at(-1)).toMatchObject({
        kind: "resolve",
        issueKey: "2862",
        resolvedBuild: "62",
      });
      writeBacks.length = 0;
      const unknownBuild = (yield* autoResolve("2867")).tasks[0]!;
      yield* whenSettled(unknownBuild.id);
      expect(yield* repository.getTask(unknownBuild.id)).toMatchObject({
        stage: "needs_human",
        workspaceSync: { status: "committed" },
        stateSyncedAt: null,
        lastError: expect.stringContaining("v1.1.10"),
      });
      expect(writeBacks).toHaveLength(0);
      yield* service.writeBack({
        connectorId: connector.id,
        action: {
          kind: "resolve",
          taskId: unknownBuild.id,
          comment: repairReport,
          assignedTo: "mock-qa",
          issueKey: "2867",
          resolution: "fixed",
          resolvedBuild: "7",
        },
      });
      expect(yield* repository.getTask(unknownBuild.id)).toMatchObject({
        stage: "completed",
        issueStatus: "resolved",
      });
      expect(writeBacks).toMatchObject([
        {
          kind: "resolve",
          resolvedBuild: "7",
          assignedTo: "mock-qa",
          comment: expect.stringContaining("问题原因：保存记录后"),
        },
      ]);
      expect(writeBacks[0]).not.toHaveProperty("comment", expect.stringContaining("执行依据"));
      writeBacks.length = 0;
      const localOnly = (yield* autoResolve("2863", false)).tasks[0]!;
      yield* whenSettled(localOnly.id);
      expect(yield* repository.getTask(localOnly.id)).toMatchObject({
        stage: "completed",
        workspaceSync: { status: "committed" },
        stateSyncedAt: null,
      });
      const beforeReview = startedTitles.filter((title) => title.startsWith("[冲突处理]")).length;
      const uncertain = (yield* service.analyzeIssues({
        connectorId: connector.id,
        scopeId: scope.id,
        scopeName: scope.name,
        issueKeys: ["2865"],
        overrideModels: { ...input.models, reviewModel: modelSelection },
        overridePolicy: { ...input.policy, actionMode: "auto_resolve", autoWriteComment: true },
      })).tasks[0]!;
      yield* whenSettled(uncertain.id);
      expect(yield* repository.getTask(uncertain.id)).toMatchObject({
        stage: "needs_human",
        workspaceSync: {
          status: "pending",
          blocker: "review_unavailable",
          requiresConfirmation: true,
        },
      });
      expect(
        (yield* repository.getTask(uncertain.id))?.workspaceSync?.resolveAfterCommit,
      ).toBeUndefined();
      expect(startedTitles.filter((title) => title.startsWith("[冲突处理]"))).toHaveLength(
        beforeReview,
      );
      expect(writeBacks).toHaveLength(0);
      yield* service.cancelTask({ taskId: uncertain.id });
      const changedAfterReview = (yield* service.analyzeIssues({
        connectorId: connector.id,
        scopeId: scope.id,
        scopeName: scope.name,
        issueKeys: ["2866"],
        overrideModels: { ...input.models, reviewModel: modelSelection },
        overridePolicy: {
          ...input.policy,
          actionMode: "auto_resolve",
          autoWriteComment: true,
          customPromptInstructions: "Check the stale record regression",
        },
      })).tasks[0]!;
      yield* whenSettled(changedAfterReview.id);
      const reviewedPrompts = startedMessages.filter(
        (message) => message.context?.issueAutomation?.issueKey === "#2866",
      );
      expect(reviewedPrompts.map((message) => message.context?.issueAutomation?.mode)).toEqual([
        "repair",
        "review",
      ]);
      for (const message of reviewedPrompts) {
        expect(message.text).toContain("Check the stale record regression");
      }
      for (const message of startedMessages) {
        expect(message.text.split("~/.codex/AGENTS.md")).toHaveLength(2);
      }
      expect(yield* repository.getTask(changedAfterReview.id)).toMatchObject({
        stage: "needs_human",
        reviewReport,
        workspaceSync: { repair: "new-repair", status: "pending", blocker: "review_changed" },
      });
      expect(writeBacks).toHaveLength(0);
      reviewChangedCandidate = false;
      producesRepair = false;
      const emptyRepair = (yield* autoResolve("2864")).tasks[0]!;
      yield* whenSettled(emptyRepair.id);
      expect(yield* repository.getTask(emptyRepair.id)).toMatchObject({
        stage: "needs_human",
        execution: { repairPreparation: "no_changes" },
        stateSyncedAt: null,
      });
      expect(writeBacks).toEqual([]);
      producesRepair = true;
      const beforeBlocked = syncAttempts;
      evidenceReport = "";
      const noReport = (yield* autoResolve("2872")).tasks[0]!;
      yield* whenSettled(noReport.id);
      expect(yield* repository.getTask(noReport.id)).toMatchObject({
        stage: "needs_human",
        diagnosisReport: null,
        workspaceSync: {
          status: "pending",
          repair: "repair",
          blocker: "report_missing",
          requiresConfirmation: true,
        },
      });
      yield* service.cancelTask({ taskId: noReport.id });
      evidenceReport = "```t3-evidence\n{malformed}\n```";
      const blocked = (yield* autoResolve("2868")).tasks[0]!;
      yield* whenSettled(blocked.id);
      evidenceReport = undefined;
      const retainedRepair = yield* repository.getTask(blocked.id);
      expect(retainedRepair).toMatchObject({
        stage: "needs_human",
        execution: { repairTarget: { branch: "feature", base: "base" } },
        workspaceSync: {
          status: "pending",
          repair: "repair",
          blocker: "evidence_missing",
          requiresConfirmation: true,
        },
      });
      expect(retainedRepair?.workspaceSync?.resolveAfterCommit).toBeUndefined();
      expect(retainedRepair?.workspaceSync?.waitingOn).toBeUndefined();
      yield* TestClock.adjust("30 seconds");
      expect(syncAttempts).toBe(beforeBlocked);
      const pinnedRepair = {
        workspaceBranch: "feature",
        targetHead: "base",
        repairCommit: "repair",
      };
      expect(
        (yield* Effect.result(
          service.confirmRepair({
            intent: "confirm",
            taskId: blocked.id,
            ...pinnedRepair,
            repairCommit: "other",
          }),
        ))._tag,
      ).toBe("Failure");
      yield* service.confirmRepair({ intent: "confirm", taskId: blocked.id, ...pinnedRepair });
      expect(yield* repository.getTask(blocked.id)).toMatchObject({
        stage: "completed",
        workspaceSync: { status: "committed" },
        stateSyncedAt: null,
      });
      expect(writeBacks).toEqual([]);

      gitBusy = true;
      const locked = (yield* autoResolve("2869", false)).tasks[0]!;
      yield* whenSettled(locked.id);
      const launchesBeforeRetry = startedMessages.length;
      const attemptsBeforeRetry = syncAttempts;
      for (let n = 0; n < 4; n++) yield* TestClock.adjust("30 seconds");
      expect(syncAttempts - attemptsBeforeRetry).toBe(3);
      const exhausted = (yield* repository.getTask(locked.id))?.workspaceSync;
      expect(exhausted).toMatchObject({
        status: "pending",
        blocker: "git_error",
        repair: "repair",
      });
      expect(exhausted?.waitingOn).toBeUndefined();
      gitBusy = false;
      yield* service.confirmRepair({ intent: "retry", taskId: locked.id, ...pinnedRepair });
      expect((yield* repository.getTask(locked.id))?.stage).toBe("completed");
      expect(startedMessages).toHaveLength(launchesBeforeRetry);

      gitBusy = true;
      const moved = (yield* autoResolve("2870")).tasks[0]!;
      yield* whenSettled(moved.id);
      gitBusy = false;
      movedHead = "elsewhere";
      yield* TestClock.adjust("30 seconds");
      expect((yield* repository.getTask(moved.id))?.workspaceSync).toMatchObject({
        status: "pending",
        requiresConfirmation: true,
        confirmationHead: movedHead,
      });
      movedHead = undefined;
      expect(writeBacks).toEqual([]);
      yield* service.cancelTask({ taskId: moved.id });

      gitBusy = true;
      const waitingComment = (yield* service.analyzeIssues({
        connectorId: connector.id,
        scopeId: scope.id,
        scopeName: scope.name,
        issueKeys: ["2871"],
        overridePolicy: {
          ...input.policy,
          actionMode: "fix_worktree_review",
          autoWriteComment: true,
        },
      })).tasks[0]!;
      yield* whenSettled(waitingComment.id);
      expect(writeBacks).toEqual([]);
      gitBusy = false;
      acceptsWriteBack = false;
      expect(
        (yield* Effect.result(
          service.confirmRepair({ intent: "confirm", taskId: waitingComment.id, ...pinnedRepair }),
        ))._tag,
      ).toBe("Failure");
      acceptsWriteBack = true;
      const unconfirmed = (yield* repository.getTask(waitingComment.id))!;
      expect(unconfirmed.stage).toBe("needs_human");
      const duplicate = yield* service.analyzeIssues({
        connectorId: connector.id,
        scopeId: scope.id,
        scopeName: scope.name,
        issueKeys: ["2871"],
      });
      expect(duplicate.tasks).toHaveLength(0);
      yield* TestClock.adjust("1 second");
      const cancelledId = IssueAutomationTaskId.make("cancel-pending-comment");
      yield* repository.upsertTask({
        ...unconfirmed,
        id: cancelledId,
        issueKey: "cancel-pending-comment",
      });
      yield* service.cancelTask({ taskId: cancelledId });
      expect((yield* repository.getTask(cancelledId))?.stage).toBe("cancelled");
      const sent = writeBacks[0]!;
      if (sent.kind !== "comment") throw new Error("Expected an automatic comment");
      const beforeRetry = detail;
      detail = {
        ...detail,
        comments: [
          {
            ...comment,
            createdAt: unconfirmed.updatedAt,
            body: sent.comment.replaceAll("\n", "\n\n"),
          },
        ],
      };
      yield* service.confirmRepair({
        intent: "confirm",
        taskId: waitingComment.id,
        ...pinnedRepair,
      });
      detail = beforeRetry;
      expect((yield* repository.getTask(waitingComment.id))?.completedAt).not.toBe(
        unconfirmed.completedAt,
      );
      expect(yield* repository.getTask(waitingComment.id)).toMatchObject({
        stage: "completed",
        commentSyncedAt: expect.any(String),
      });
      yield* service.confirmRepair({
        intent: "confirm",
        taskId: waitingComment.id,
        ...pinnedRepair,
      });
      expect(writeBacks).toMatchObject([{ kind: "comment", issueKey: "2871" }]);
      writeBacks.length = 0;
      targetBranch = "main";

      testRulePause = true;
      runs.length = 0;
      const pauseRule = yield* service.saveProfile({ ...input, enabled: true });
      expect((yield* service.triggerPoll({ profileId: pauseRule.id })).enqueuedCount).toBe(2);
      yield* Deferred.await(pauseRunWaiting);
      const taskFor = (issueKey: string) =>
        Effect.map(service.getState, (state) =>
          state.tasks.find((task) => task.issueKey === issueKey)!,
        );
      const runningPollTask = yield* taskFor("2851");
      const queuedPollTask = yield* taskFor("2852");
      expect(queuedPollTask.stage).toBe("queued");
      const manual = (yield* service.analyzeIssues({
        connectorId: connector.id,
        profileId: pauseRule.id,
        scopeId: scope.id,
        scopeName: scope.name,
        issueKeys: ["2847"],
      })).tasks[0]!;
      holdPoll = true;
      const stalePoll = yield* service
        .triggerPoll({ profileId: pauseRule.id })
        .pipe(Effect.forkChild);
      yield* Deferred.await(stalePollStarted);

      yield* service.setProfileEnabled({ profileId: pauseRule.id, enabled: false });
      expect((yield* taskFor("2852")).stage).toBe("cancelled");
      expect((yield* service.getState).tasks.find((task) => task.id === manual.id)?.stage).toBe(
        "queued",
      );
      yield* service.cancelTask({ taskId: manual.id });
      yield* Deferred.await(pauseRequested);
      expect((yield* taskFor("2851")).stage).toBe("pausing");
      holdPoll = false;
      for (const [capability, expectedStage] of [
        [{}, "cancelling"],
        [{ supportsPauseStages: true }, "pausing"],
      ] as const) {
        const remoteInput = { connectorId: connector.id, scopeId: scope.id, ...capability };
        const list = yield* service.listRemoteIssues(remoteInput);
        const located = yield* service.listRemoteIssues({
          connectorId: connector.id,
          issueKey: "2851",
          ...capability,
        });
        expect(located.issues[0]).toMatchObject({ scopeId: scope.id, latestStage: expectedStage });
        const scan = yield* service.scanProfileIssues({ profileId: pauseRule.id, ...capability });
        const detail = yield* service.getRemoteIssueDetail({ ...remoteInput, issueKey: "2851" });
        expect
          .soft(list.issues.find((issue) => issue.key === "2851")?.latestStage)
          .toBe(expectedStage);
        expect
          .soft(scan.issues.find((issue) => issue.key === "2851")?.latestStage)
          .toBe(expectedStage);
        expect.soft(detail.latestStage).toBe(expectedStage);
      }
      holdPoll = true;
      yield* service.saveProfile({ ...input, id: pauseRule.id, enabled: true });
      expect(runs).toHaveLength(1);
      yield* Deferred.succeed(releaseStalePoll, undefined);
      expect((yield* Fiber.join(stalePoll)).enqueuedCount).toBe(0);
      yield* Deferred.succeed(confirmPause, undefined);

      const resumed = yield* whenSettled(runningPollTask.id);
      const runningTask = resumed.tasks.find((task) => task.id === runningPollTask.id)!;
      const pauseSnapshot = {
        ...resumed,
        tasks: (["pausing", "paused", "resuming"] as const).map((stage) => ({
          ...runningTask,
          stage,
        })),
      };
      const legacy = IssueAutomationService.issueAutomationSnapshotForClient(
        pauseSnapshot,
        undefined,
      );
      expect(legacy.tasks.map((task) => task.stage)).toEqual([
        "cancelling",
        "diagnosing",
        "diagnosing",
      ]);
      expect(legacy.tasks[0]!.steps.map((step) => step.stage)).not.toContain("paused");
      expect(legacy.tasks[0]!.steps.map((step) => step.stage)).not.toContain("resuming");
      expect(IssueAutomationService.issueAutomationSnapshotForClient(pauseSnapshot, true)).toBe(
        pauseSnapshot,
      );
      expect(resumed.tasks.filter((task) => task.issueKey === "2851")).toEqual([
        expect.objectContaining({
          id: runningPollTask.id,
          stage: "completed",
          primaryThreadId: threadId,
          primaryRunId: newRunId,
          diagnosisReport,
          steps: expect.arrayContaining([expect.objectContaining({ stage: "paused" })]),
        }),
      ]);
      expect(resumed.tasks.filter((task) => task.issueKey === "2852")).toEqual([
        expect.objectContaining({
          id: queuedPollTask.id,
          stage: "cancelled",
          primaryThreadId: null,
        }),
      ]);
      expect(
        startedMessages.filter((message) => message.context?.issueAutomation?.issueKey === "#2851"),
      ).toHaveLength(1);

      yield* repository.upsertTask({
        ...queuedPollTask,
        id: IssueAutomationTaskId.make("save-profile-queue"),
        issueKey: "2854",
      });
      yield* service.saveProfile({ ...input, id: pauseRule.id, enabled: false });
      expect((yield* taskFor("2854")).stage).toBe("cancelled");

      yield* service.setProfileEnabled({ profileId: rule.id, enabled: true });
      yield* repository.upsertTask({
        ...queuedPollTask,
        id: IssueAutomationTaskId.make("write-back-queue"),
        profileId: rule.id,
        issueKey: "2855",
      });
      yield* service.setProfileEnabled({ profileId: rule.id, enabled: false });
      expect((yield* taskFor("2855")).stage).toBe("queued");

      const fs = yield* FileSystem.FileSystem;
      const retained = yield* fs.makeTempFileScoped();
      yield* fs.writeFileString(retained, "incident");
      const legacySource = { id: "feedback-4120", kind: "log" as const, path: retained };
      const source = { ...legacySource, feedbackVerified: true as const };
      const collected = {
        at: queuedPollTask.createdAt,
        stage: "routing" as const,
        message: "已取得现场材料",
      };
      const beforeLaunch = {
        ...queuedPollTask,
        id: IssueAutomationTaskId.make("paused-before-launch"),
        issueKey: "2856",
        stage: "paused" as const,
        steps: [
          ...queuedPollTask.steps,
          { ...collected, evidenceSources: [source, { ...source, id: "feedback-99" }] },
        ],
      };
      yield* repository.upsertTask(beforeLaunch);
      const legacyId = IssueAutomationTaskId.make("paused-with-legacy-feedback");
      yield* repository.upsertTask({
        ...beforeLaunch,
        id: legacyId,
        steps: [{ ...collected, evidenceSources: [legacySource] }],
      });
      const addedId = IssueAutomationTaskId.make("paused-with-added-feedback");
      yield* repository.upsertTask({ ...beforeLaunch, id: addedId, issueKey: "2857" });
      const budgetIds = ["budget-full", "budget-short"].map((key) =>
        IssueAutomationTaskId.make(key),
      );
      for (const id of budgetIds)
        yield* repository.upsertTask({ ...beforeLaunch, id, issueKey: id });
      yield* service.saveProfile({
        ...input,
        id: pauseRule.id,
        enabled: true,
        repositories: {
          primaryProjectId: project.id,
          linkedProjectIds: [routedProject.id],
          moduleMappings: [{ pattern: "Routed module", projectId: routedProject.id }],
        },
      });
      const rerouted = (yield* whenSettled(beforeLaunch.id)).tasks.find(
        (task) => task.id === beforeLaunch.id,
      );
      expect(rerouted?.targetProjectId).toBe(routedProject.id);
      expect(rerouted?.steps.findLast((step) => step.evidenceSources)?.evidenceSources).toEqual([
        source,
      ]);
      for (const taskId of [legacyId, addedId, ...budgetIds]) {
        const task = yield* service.subscribe.pipe(
          Stream.map((snapshot) => snapshot.tasks.find((row) => row.id === taskId)),
          Stream.filter((task) => task?.completedAt != null),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
        );
        const inputs = task?.steps.findLast((step) => step.evidenceSources)?.evidenceSources;
        expect(inputs?.map((file) => file.id)).toEqual(
          taskId === addedId ? [source.id] : taskId === legacyId ? [] : ["attachment-1"],
        );
        expect(task?.steps.some((step) => step.stage === "diagnosing")).toBe(true);
      }

      const staleResumeId = IssueAutomationTaskId.make("stale-resuming");
      const pauseSentinelId = IssueAutomationTaskId.make("stale-paused");
      yield* repository.upsertTask({
        ...runningPollTask,
        id: staleResumeId,
        stage: "resuming",
        primaryRunId: newRunId,
      });
      yield* repository.upsertTask({ ...beforeLaunch, id: pauseSentinelId });
      yield* service.deleteProfile({ profileId: pauseRule.id });
      const reconciled = yield* Stream.fromQueue(snapshots).pipe(
        Stream.filter((snapshot) =>
          snapshot.tasks.some((task) => task.id === pauseSentinelId && task.stage === "cancelled"),
        ),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );
      expect
        .soft(reconciled.tasks.find((task) => task.id === staleResumeId)?.stage)
        .toBe("cancelled");

      const missingRunId = IssueAutomationTaskId.make("task-with-removed-run");
      yield* repository.upsertTask({
        ...runningPollTask,
        id: missingRunId,
        primaryRunId: RunId.make("missing-run"),
      });
      expect
        .soft((yield* Effect.result(service.cancelTask({ taskId: missingRunId })))._tag)
        .toBe("Success");
      expect.soft((yield* repository.getTask(missingRunId))?.stage).toBe("cancelled");
      const missingThreadTaskId = IssueAutomationTaskId.make("task-with-removed-thread");
      yield* repository.upsertTask({
        ...runningPollTask,
        id: missingThreadTaskId,
        primaryThreadId: missingThreadId,
      });
      yield* service.cancelTask({ taskId: missingThreadTaskId });
      expect((yield* repository.getTask(missingThreadTaskId))?.stage).toBe("cancelled");
      const deletedThreadTaskId = IssueAutomationTaskId.make("task-with-deleted-thread");
      yield* repository.upsertTask({
        ...runningPollTask,
        id: deletedThreadTaskId,
        primaryThreadId: deletedThreadId,
        primaryRunId: oldRunId,
      });
      yield* service.cancelTask({ taskId: deletedThreadTaskId });
      expect((yield* repository.getTask(deletedThreadTaskId))?.stage).toBe("cancelled");

      const quietRule = yield* service.saveProfile({
        ...input,
        enabled: false,
        filter: { ...input.filter, maxConcurrency: 3 },
        policy: { ...input.policy, autoWriteComment: true },
      });
      writeBacks.length = 0;
      const quietKeys = ["quiet-1", "quiet-2", "quiet-3", "quiet-4"];
      const quietTasks = yield* service.analyzeIssues({
        connectorId: connector.id,
        scopeId: scope.id,
        scopeName: scope.name,
        profileId: quietRule.id,
        issueKeys: quietKeys,
      });
      yield* Deferred.await(fourthStarted);
      expect(quietTracking.size).toBe(3);
      yield* Deferred.succeed(releaseQuiet, undefined);
      yield* whenSettled(quietTasks.tasks[0]!.id);
      expect(
        writeBacks.map((action) => (action.kind === "comment" ? action.issueKey : "")).sort(),
      ).toEqual(quietKeys);

      const preparePending = (id: string, conflict: boolean, targetProjectId: ProjectId) =>
        repository.upsertTask({
          ...ordinary,
          id: IssueAutomationTaskId.make(id),
          targetProjectId,
          stage: "needs_human",
          workspaceSync: {
            branch: id === "conflict-A" ? "feature" : "main",
            base: "base",
            repair: conflict ? "repair" : "resolved",
            status: "pending",
          },
        });
      holdResolver = true;
      yield* preparePending("conflict-A", true, project.id);
      yield* preparePending("unrelated-B", false, routedProject.id);
      const pendingA = yield* service
        .confirmRepair({
          intent: "confirm",
          taskId: IssueAutomationTaskId.make("conflict-A"),
          workspaceBranch: "feature",
        })
        .pipe(Effect.forkChild);
      yield* Deferred.await(resolverWaiting);
      yield* service.confirmRepair({
        intent: "confirm",
        taskId: IssueAutomationTaskId.make("unrelated-B"),
        workspaceBranch: "main",
      });
      expect((yield* repository.getTask(IssueAutomationTaskId.make("unrelated-B")))?.stage).toBe(
        "completed",
      );
      yield* Deferred.succeed(releaseResolver, undefined);
      yield* Fiber.join(pendingA);
      expect((yield* repository.getTask(IssueAutomationTaskId.make("conflict-A")))?.stage).toBe(
        "needs_human",
      );

      discardRepair = true;
      yield* preparePending("discarded", true, project.id);
      const discardedId = IssueAutomationTaskId.make("discarded");
      const pending = (yield* repository.getTask(discardedId))!;
      yield* repository.upsertTask({
        ...pending,
        workspaceSync: { ...pending.workspaceSync!, resolveAfterCommit: true },
      });
      const writesBeforeDiscard = writeBacks.length;
      expect(
        (yield* Effect.result(
          service.confirmRepair({
            intent: "confirm",
            taskId: discardedId,
            workspaceBranch: "main",
          }),
        ))._tag,
      ).toBe("Failure");
      expect(yield* repository.getTask(discardedId)).toMatchObject({
        stage: "needs_human",
        workspaceSync: { base: "base", repair: "repair", status: "pending" },
      });
      expect(writeBacks).toHaveLength(writesBeforeDiscard);

      const waitingRule = yield* service.saveProfile({
        ...input,
        filter: { ...input.filter, maxConcurrency: 3 },
        policy: { ...input.policy, autoWriteComment: false },
        feishuNotification: { enabled: true, webhook: Redacted.make(webhook) },
      });
      const dispatch = (
        profileId: typeof waitingRule.id,
        issueKeys: string[],
        instanceKey?: string,
      ) =>
        service.analyzeIssues({
          connectorId: connector.id,
          scopeId: scope.id,
          scopeName: scope.name,
          profileId,
          issueKeys,
          ...(instanceKey ? { instanceKey } : {}),
        });
      const waiting = yield* dispatch(waitingRule.id, [
        "quiet-ask-1",
        "quiet-ask-2",
        "quiet-ask-3",
      ]);
      yield* Deferred.await(threeQuestions);
      yield* dispatch(quietRule.id, ["quiet-fourth"]);
      yield* Deferred.await(otherRuleStarted);

      const instanceB = { ...connector, baseUrl: "https://b.example.test" };
      yield* repository.upsertConnector(instanceB, true);
      for (const stale of [{}, { instanceKey: waiting.tasks[0]!.execution!.instanceKey }]) {
        const rejected = yield* Effect.result(
          service.analyzeIssues({
            connectorId: connector.id,
            scopeId: scope.id,
            scopeName: scope.name,
            issueKeys: ["stale"],
            ...stale,
          }),
        );
        expect(rejected).toMatchObject({
          _tag: "Failure",
          failure: { operation: "instanceKey" in stale ? "readConnector" : "analyzeIssues" },
        });
      }
      const saveB = { ...input, id: waitingRule.id, enabled: false };
      for (const stale of [saveB, { ...saveB, bindingVersion: 0 }])
        expect((yield* Effect.result(service.saveProfile(stale)))._tag).toBe("Failure");
      expect((yield* repository.getProfile(waitingRule.id))?.requiresRebind).toBe(true);
      const bindingVersion = (yield* service.getState).connectors[0]!.bindingVersion!;
      expect(
        (yield* Effect.result(
          service.saveProfile({
            ...saveB,
            bindingVersion,
            repositories: {
              ...input.repositories,
              moduleMappings: [{ pattern: "old", projectId: ProjectId.make("removed") }],
            },
          }),
        ))._tag,
      ).toBe("Failure");
      const webhookB = webhook + "-instance-b";
      yield* service.saveProfile({
        ...saveB,
        bindingVersion,
        feishuNotification: {
          enabled: true,
          webhook: Redacted.make(webhookB),
        },
      });
      const selected = waiting.tasks[0]!;
      const remote = { connectorId: connector.id, scopeId: scope.id, issueKey: selected.issueKey };
      expect((yield* service.getRemoteIssueDetail(remote)).latestTaskId).toBeNull();
      expect(
        (yield* Effect.result(service.getRemoteIssueDetail({ ...remote, taskId: selected.id })))
          ._tag,
      ).toBe("Failure");
      const writesBefore = writeBacks.length;
      const create = {
        kind: "create" as const,
        scopeId: scope.id,
        title: "测试缺陷",
        steps: "复现步骤",
      };
      const currentInstance = (yield* service.getState).connectors[0]!.instanceKey!;
      for (const request of [
        { connectorId: connector.id, action: create },
        {
          connectorId: connector.id,
          instanceKey: currentInstance,
          action: { ...create, scopeId: "unknown" },
        },
      ])
        expect((yield* Effect.result(service.writeBack(request)))._tag).toBe("Failure");
      for (const taskId of [selected.id, undefined])
        expect(
          (yield* Effect.result(
            service.writeBack({
              connectorId: connector.id,
              action: {
                kind: "resolve",
                issueKey: selected.issueKey,
                resolution: "fixed",
                resolvedBuild: "trunk",
                ...(taskId ? { taskId } : {}),
              },
            }),
          ))._tag,
        ).toBe("Failure");
      expect(writeBacks).toHaveLength(writesBefore);
      yield* Deferred.succeed(answerQuestions, undefined);
      yield* whenSettled(selected.id);
      expect(outbound.filter((post) => post.url === webhookB)).toHaveLength(0);
      const currentTask = (yield* dispatch(
        waitingRule.id,
        ["quiet-current"],
        (yield* service.getState).connectors[0]!.instanceKey,
      )).tasks[0]!;
      yield* whenSettled(currentTask.id);
      expect(outbound.some((post) => post.url === webhookB)).toBe(true);
      const beforeProgress = writeBacks.length;
      const progressOnly = (yield* dispatch(
        waitingRule.id,
        ["quiet-progress-only"],
        currentTask.execution!.instanceKey,
      )).tasks[0]!;
      const afterProgress = yield* whenSettled(progressOnly.id);
      expect(afterProgress.tasks.find((task) => task.id === progressOnly.id)).toMatchObject({
        stage: "needs_human",
        diagnosisReport: null,
        commentSyncedAt: null,
      });
      expect(writeBacks).toHaveLength(beforeProgress);
      const launchesBeforeEvidence = startedMessages.length;
      detail = { ...detail, stepsMarkdown: "米家反馈日志，反馈 ID 4120" };
      const optionalFeedback = (yield* dispatch(
        waitingRule.id,
        ["quiet-feedback"],
        currentTask.execution!.instanceKey,
      )).tasks[0]!;
      yield* whenSettled(optionalFeedback.id);
      expect(yield* repository.getTask(optionalFeedback.id)).toMatchObject({
        stage: "completed",
        lastError: null,
        diagnosisReport: "Quiet final",
      });
      expect(startedMessages).toHaveLength(launchesBeforeEvidence + 1);
      const prompt = startedMessages.at(-1)!.text;
      expect(prompt).toContain("只读诊断仅使用工单附件");
      expect(prompt).not.toContain("ym-miot-platform-ops");
      expect(prompt).not.toContain("ym-rn-log-analyzer");
      expect(prompt).not.toContain("miwear-feedback-export");
      expect(writeBacks).toHaveLength(beforeProgress);
      for (const stage of [
        "queued",
        "routing",
        "diagnosing",
        "reviewing",
        "writing_back",
      ] as const) {
        yield* repository.upsertTask({
          ...currentTask,
          id: IssueAutomationTaskId.make("recovery-" + stage),
          issueKey: "recovery-" + stage,
          profileId: null,
          stage,
          actionMode: "diagnose_only",
          completedAt: null,
          targetProjectId: project.id,
          primaryThreadId: repairThreadId,
          primaryRunId: repairRunId,
          reviewThreadId: stage === "reviewing" ? repairThreadId : null,
          ...(stage === "reviewing" ? { reviewRunId: repairRunId } : {}),
          execution: { ...currentTask.execution!, autoWriteComment: false },
          steps: [],
        });
      }
      for (const stage of ["diagnosing", "reviewing"] as const) {
        const interrupted = (yield* repository.getTask(
          IssueAutomationTaskId.make("recovery-" + stage),
        ))!;
        yield* repository.upsertTask({
          ...interrupted,
          id: IssueAutomationTaskId.make("recovery-old-feedback-" + stage),
          issueKey: "old-feedback-" + stage,
          diagnosisReport: null,
          reviewReport: null,
          steps: [
            {
              at: interrupted.createdAt,
              stage: "routing",
              message: "已取得现场材料",
              evidenceSources: [
                { id: "feedback-4120", kind: "log", path: "/legacy/feedback-4120-other.log" },
              ],
            },
          ],
        });
      }
      holdResolver = false;
      const inFlight = (yield* repository.getTask(
        IssueAutomationTaskId.make("recovery-diagnosing"),
      ))!;
      const target = { branch: "feature", base: "base" };
      const prepared = { ...target, repair: "repair", status: "pending" as const };
      const ready = {
        ...prepared,
        waitingOn: { head: "base", tree: "repair", approved: false, attempts: 0 },
      };
      for (const [key, overrides] of [
        ["unsaved", {}],
        ["unreviewed", { stage: "reviewing", workspaceSync: prepared }],
        ["validated", { workspaceSync: ready }],
        ["conflict", { workspaceSync: { ...ready, branch: "main" } }],
        [
          "committed",
          { workspaceSync: { ...prepared, status: "committed", committedHead: "target-sha" } },
        ],
        [
          "writing",
          {
            stage: "writing_back",
            workspaceSync: {
              ...prepared,
              status: "committed",
              commentAfterCommit: true,
              committedHead: "target-sha",
            },
          },
        ],
      ] as const) {
        yield* repository.upsertTask({
          ...inFlight,
          ...overrides,
          id: IssueAutomationTaskId.make("recovery-" + key),
          issueKey: key,
          actionMode: "fix_worktree_review",
          worktreeBranch: repairBranch,
          execution: {
            ...inFlight.execution!,
            requiresWorkspaceSync: true,
            repairTarget: target,
            autoWriteComment: key === "writing",
          },
        });
      }
      const syncsBeforeRestart = syncAttempts;
      yield* Effect.gen(function* () {
        const restarted = yield* IssueAutomationService.IssueAutomationService;
        const recovered = yield* restarted.subscribe.pipe(
          Stream.filter(
            (state) =>
              state.activeRunCount === 0 &&
              state.tasks.filter(
                (task) => task.id.startsWith("recovery-") && task.completedAt !== null,
              ).length === 13 &&
              state.tasks.some(
                (task) =>
                  task.id === "recovery-conflict" && task.workspaceSync?.blocker === "conflict",
              ) &&
              state.tasks.some(
                (task) => task.id === "recovery-validated" && task.stage === "completed",
              ),
          ),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
        );
        const taskAt = (stage: string) =>
          recovered.tasks.find((task) => task.id === "recovery-" + stage);
        expect(taskAt("queued")?.stage).toBe("cancelled");
        expect(taskAt("routing")?.stage).toBe("cancelled");
        expect(taskAt("diagnosing")).toMatchObject({
          stage: "completed",
          diagnosisReport: repairProjection().messages[0]!.text,
        });
        expect(taskAt("reviewing")).toMatchObject({
          stage: "needs_human",
          reviewReport: repairProjection().messages[0]!.text,
        });
        expect(taskAt("writing_back")?.stage).toBe("needs_human");
        for (const key of ["unsaved", "unreviewed"])
          expect(taskAt(key)).toMatchObject({
            stage: "needs_human",
            workspaceSync: {
              status: "pending",
              repair: "repair",
              blocker: "interrupted",
              requiresConfirmation: true,
            },
          });
        expect(taskAt("committed")).toMatchObject({
          stage: "completed",
          workspaceSync: { status: "committed", committedHead: "target-sha" },
        });
        expect(taskAt("writing")).toMatchObject({
          stage: "needs_human",
          workspaceSync: { status: "committed", committedHead: "target-sha" },
        });
        expect(taskAt("conflict")?.workspaceSync).toMatchObject({
          status: "pending",
          requiresConfirmation: true,
        });
        expect(taskAt("conflict")?.workspaceSync?.waitingOn).toBeUndefined();
        expect(syncAttempts - syncsBeforeRestart).toBe(2);
        for (const stage of ["diagnosing", "reviewing"]) {
          const saved = taskAt("old-feedback-" + stage);
          expect(saved).toMatchObject({
            stage: "needs_human",
            diagnosisReport: null,
            reviewReport: null,
          });
          expect(saved?.steps.at(-1)?.message).toContain("反馈");
        }
      }).pipe(
        Effect.provide(
          Layer.fresh(IssueAutomationService.layer).pipe(
            Layer.provide(
              Layer.succeed(IssueAutomationRepository.IssueAutomationRepository, {
                ...repository,
                listProfiles: Effect.succeed([]),
              }),
            ),
          ),
        ),
      );
      expect(startedMessages).toHaveLength(launchesBeforeEvidence + 1);
      expect(writeBacks).toHaveLength(beforeProgress);
    }).pipe(Effect.provide(IssueAutomationService.layer.pipe(Layer.provideMerge(dependencies))));
  }),
);

it.effect.each([
  {
    actionMode: "diagnose_only",
    stage: "completed",
    hasConfirmedRepair: false,
    lastError: null,
    expectedStatus: "诊断完成",
  },
  {
    actionMode: "fix_worktree_review",
    stage: "completed",
    hasConfirmedRepair: true,
    lastError: null,
    expectedStatus: "修复完成",
    workspaceSync: {
      branch: "feature",
      repair: "abc123",
      base: "base",
      status: "committed",
      committedHead: "def456",
      message: "fake-cookie-example",
    },
    expectedSync: ["代码同步：已同步 · feature@def456", "修复提交：abc123", "禅道写回：未写回"],
  },
  {
    actionMode: "auto_resolve",
    stage: "completed",
    hasConfirmedRepair: false,
    lastError: null,
    expectedStatus: "修复任务结束，待确认",
  },
  {
    actionMode: "auto_resolve",
    stage: "diagnosing",
    hasConfirmedRepair: false,
    lastError: null,
    expectedStatus: "修复任务待输入",
  },
  {
    actionMode: "fix_worktree_review",
    stage: "needs_human",
    hasConfirmedRepair: true,
    lastError: null,
    expectedStatus: "修复待人工复核",
    workspaceSync: {
      branch: "main",
      repair: "abc123",
      base: "base",
      status: "pending",
      blocker: "evidence_missing",
      message: "fake-cookie-example",
    },
    expectedSync: [
      "代码同步：已保留修复，待人工确认 · main",
      "阻塞原因：现场材料、读取记录或证据格式无法核实",
    ],
  },
  {
    actionMode: "auto_resolve",
    stage: "failed",
    hasConfirmedRepair: false,
    lastError: null,
    expectedStatus: "修复任务失败",
  },
  {
    actionMode: "fix_worktree_review",
    stage: "failed",
    hasConfirmedRepair: false,
    lastError: "waitForModelResult: 连续 25 分钟未检测到任务进展",
    expectedStatus: "修复任务失败：等待模型超时",
  },
  {
    actionMode: "auto_resolve",
    stage: "failed",
    hasConfirmedRepair: false,
    lastError: "runModelTurn: 模型会话以状态 interrupted 结束",
    expectedStatus: "修复任务失败：模型运行已中止",
  },
  {
    actionMode: "fix_worktree_review",
    stage: "failed",
    hasConfirmedRepair: false,
    lastError: "未检测到本次修复产生的代码变更",
    expectedStatus: "修复任务失败：未检测到代码变更",
  },
  {
    actionMode: "auto_resolve",
    stage: "failed",
    hasConfirmedRepair: false,
    lastError: "Error: 请求被拒绝 (HTTP 403), Cookie: session=fake-cookie-example\n    at provider",
    expectedStatus: "修复任务失败",
  },
] as const)(
  "formats the Feishu result for $actionMode / $stage / repair evidence $hasConfirmedRepair",
  (example) =>
    Effect.gen(function* () {
      const { actionMode, stage, hasConfirmedRepair, lastError, expectedStatus } = example;
      const http = yield* HttpClient.HttpClient;
      const sent = yield* sendFeishuTaskNotification(
        http,
        Effect.succeed("https://open.feishu.cn/open-apis/bot/v2/hook/test-webhook"),
        {
          platform: IssueAutomationPlatformKind.make("zentao"),
          stage,
          actionMode,
          ...("workspaceSync" in example ? { workspaceSync: example.workspaceSync } : {}),
          stateSyncedAt: null,
          commentSyncedAt: null,
          lastError,
          displayKey: "#2846",
          issueTitle: "Pairing screen stays blank",
          issueUrl: "https://zentao.example.com/bug-view-2846.html",
          issueStatus: "active",
          scopeName: "Example App",
          assignee: null,
        },
        {
          appDisplayName: "Example T3 (Dev)",
          hasConfirmedRepair,
          awaitingUserInput: stage === "diagnosing",
        },
      ).pipe(
        Effect.provideService(FetchHttpClient.Fetch, async (_url, init) => {
          expect(String(init?.body)).not.toContain("fake-cookie-example");
          if ("expectedSync" in example)
            for (const line of example.expectedSync) expect(String(init?.body)).toContain(line);
          const payload = JSON.parse(String(init?.body));
          expect(payload.content.post.zh_cn.title).toBe("Example T3 (Dev) · 禅道问题自动分析");
          expect(payload.content.post.zh_cn.content[0]).toEqual([
            { tag: "text", text: `任务状态：${expectedStatus}` },
          ]);
          return Response.json({ code: 0 });
        }),
      );
      expect(sent).toBe(true);
    }).pipe(Effect.provide(FetchHttpClient.layer)),
);
