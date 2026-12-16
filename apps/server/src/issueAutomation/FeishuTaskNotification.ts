import { isIssueAutomationFeishuWebhook, type IssueAutomationTask } from "@t3tools/contracts";
import { issueAutomationWorkbenchTitleZh } from "@t3tools/shared/issueAutomationTitle";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import { zenTaoBugStatusLabel } from "./connectors/zentao/ZenTaoClient.ts";
import { repairBlockerText } from "./repairSync.ts";

type FeishuTask = Pick<
  IssueAutomationTask,
  | "actionMode"
  | "assignee"
  | "displayKey"
  | "issueStatus"
  | "issueTitle"
  | "issueUrl"
  | "lastError"
  | "platform"
  | "scopeName"
  | "stage"
  | "workspaceSync"
  | "execution"
  | "stateSyncedAt"
  | "commentSyncedAt"
>;

function repairFailureStatus(task: FeishuTask): string {
  if (/at capacity|capacity limit|资源不足/i.test(task.lastError ?? ""))
    return "修复任务失败：模型容量不足";
  if (/interrupted|cancelled/.test(task.lastError ?? "")) return "修复任务失败：模型运行已中止";
  if (task.lastError === "未检测到本次修复产生的代码变更") return "修复任务失败：未检测到代码变更";
  if (/超时|timed out|waitForModelResult/i.test(task.lastError ?? ""))
    return "修复任务失败：等待模型超时";
  return "修复任务失败";
}

function formatTaskStatus(task: FeishuTask, hasConfirmedRepair: boolean) {
  switch (task.stage) {
    case "needs_human":
      if (task.actionMode === "diagnose_only") return "诊断待人工复核";
      if (task.workspaceSync?.waitingOn) return "修复等待同步";
      if (
        task.workspaceSync?.status === "committed" &&
        (task.workspaceSync.resolveAfterCommit || task.workspaceSync.commentAfterCommit)
      )
        return "修复已同步，禅道待写回";
      return "修复待人工复核";
    case "failed":
      return task.actionMode === "diagnose_only" ? "诊断失败" : repairFailureStatus(task);
    case "completed":
      if (task.actionMode === "diagnose_only") return "诊断完成";
      return hasConfirmedRepair ? "修复完成" : "修复任务结束，待确认";
    default:
      return undefined;
  }
}

function repairSummary(task: FeishuTask) {
  if (task.actionMode === "diagnose_only") return [];
  const sync = task.workspaceSync;
  if (!sync) {
    if (task.execution?.repairPreparation === "no_changes") return ["代码同步：暂无修改"];
    if (task.execution?.repairPreparation === "failed")
      return ["代码同步：未保存提交，请检查修复工作区"];
    return [];
  }
  const status =
    sync.status === "committed"
      ? "已同步"
      : sync.waitingOn
        ? "等待自动重试"
        : sync.blocker === "git_error"
          ? "同步失败，可手动重试"
          : "已保留修复，待人工确认";
  const reason = sync.blocker
    ? repairBlockerText[sync.blocker]
    : sync.waitingOn
      ? "修复涉及的文件有本地编辑"
      : undefined;
  return [
    `代码同步：${status} · ${sync.branch}${sync.committedHead ? "@" + sync.committedHead.slice(0, 12) : ""}`,
    `修复提交：${sync.repair.slice(0, 12)}`,
    ...(reason ? [`阻塞原因：${reason}`] : []),
    `禅道写回：${task.stateSyncedAt ? "已核对解决状态" : task.commentSyncedAt ? "已写入评论" : "未写回"}`,
  ];
}

const FeishuResponse = Schema.Union([
  Schema.Struct({ code: Schema.Number }),
  Schema.Struct({ StatusCode: Schema.Number }),
]);

export const sendFeishuTaskNotification = Effect.fn("IssueAutomation.sendFeishuTaskNotification")(
  function* <E>(
    httpClient: HttpClient.HttpClient,
    getWebhook: Effect.Effect<string | undefined, E>,
    task: FeishuTask,
    result: {
      readonly appDisplayName: string;
      readonly hasConfirmedRepair: boolean;
      readonly awaitingUserInput?: boolean;
    },
  ) {
    if (task.platform !== "zentao") return true;
    const status = result.awaitingUserInput
      ? task.actionMode === "diagnose_only"
        ? "诊断任务待输入"
        : "修复任务待输入"
      : formatTaskStatus(task, result.hasConfirmedRepair);
    if (status === undefined) return true;
    const webhook = yield* getWebhook;
    if (webhook === undefined) return true;
    if (!isIssueAutomationFeishuWebhook(webhook)) return false;

    const text = (value: string) => ({ tag: "text", text: value });
    const request = yield* HttpClientRequest.post(webhook).pipe(
      HttpClientRequest.bodyJson({
        msg_type: "post",
        content: {
          post: {
            zh_cn: {
              title: `${result.appDisplayName} · ${issueAutomationWorkbenchTitleZh}`,
              content: [
                [text(`任务状态：${status}`)],
                ...(result.awaitingUserInput
                  ? []
                  : repairSummary(task).map((line) => [text(line)])),
                [
                  text("禅道 Bug："),
                  { tag: "a", text: `${task.displayKey} ${task.issueTitle}`, href: task.issueUrl },
                ],
                [text(`Bug 状态：${zenTaoBugStatusLabel(task.issueStatus)}`)],
                [text(`项目名：${task.scopeName}`)],
                [text(`负责人：${task.assignee || "未指派"}`)],
              ],
            },
          },
        },
      }),
    );
    const response = yield* HttpClient.withScope(httpClient).execute(request);
    if (response.status < 200 || response.status >= 300) return false;
    const body = yield* HttpClientResponse.schemaBodyJson(FeishuResponse)(response);
    return ("code" in body ? body.code : body.StatusCode) === 0;
  },
  Effect.scoped,
  Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
  Effect.withTracerEnabled(false),
  Effect.timeoutOption("5 seconds"),
  Effect.map((result) => result._tag === "Some" && result.value),
  Effect.orElseSucceed(() => false),
);
