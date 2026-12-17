// oxlint-disable effecttsgo/node-builtin-import -- The plugin streams local evidence files.
import * as NodeFSP from "node:fs/promises";
import * as NodeStreamPromises from "node:stream/promises";
import * as Effect from "effect/Effect";
import { IssueAutomationError } from "@t3tools/contracts";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  IssueAutomationPlatformKind,
  type IssueAutomationPlatformDescriptor,
  type IssueAutomationWriteKind,
} from "@t3tools/contracts";

import { mcpFetch, McpConnectionError } from "../../IssueAutomationMcp.ts";
import type {
  IssuePlatformPlugin,
  PlatformIssueSummary,
  PlatformIssueDetail,
  PlatformCredentials,
} from "../../plugin/IssuePlatformPlugin.ts";
import {
  buildZenTaoBugWebUrl,
  cleanUserDisplayName,
  decodeHtmlEntities,
  markdownToZenTaoHtml,
  normalizeZenTaoBaseUrl,
  sortZenTaoScopesDesc,
  zenTaoBugStatusLabel,
  zenTaoHtmlToMarkdown,
  zenTaoTimestamp,
} from "./ZenTaoClient.ts";

const platform = IssueAutomationPlatformKind.make("zentao");

const descriptor: IssueAutomationPlatformDescriptor = {
  platform,
  displayName: "禅道 (MCP)",
  description: "通过兼容的禅道 MCP 服务读取产品和 Bug，并按服务权限写回",
  implemented: true,
  scopeNoun: "产品",
  issueNoun: "Bug",
  authFields: [
    {
      key: "mcpUrl",
      label: "MCP 服务地址",
      placeholder: "https://mcp.example.com/zentao/mcp",
      kind: "url",
      required: true,
    },
  ],
};

const maxPageSize = 20;
const readTools = ["list_products", "search_bugs", "get_bug"];
const writeTools = {
  comment: "add_bug_comment",
  confirm: "confirm_bug",
  resolve: "resolve_bug",
  close: "close_bug",
  activate: "activate_bug",
  create: "create_bug",
} satisfies Record<IssueAutomationWriteKind, string>;

const writeKinds = Object.keys(writeTools) as IssueAutomationWriteKind[];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function record(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function records(value: unknown) {
  return (Array.isArray(value) ? value : Object.values(record(value))).map(record);
}

function text(value: unknown): string {
  return typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
}

function entries(value: unknown) {
  return Object.entries(record(value)).flatMap(([id, name]) =>
    id && id !== "_empty_" && typeof name === "string"
      ? [{ id, name: decodeHtmlEntities(name) }]
      : [],
  );
}

function normalizeZenTaoWebUrl(value: string): string {
  if (!value.trim()) return "";
  const url = URL.parse(value.trim());
  if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw McpConnectionError.create("请输入有效的禅道网页地址。");
  }
  return normalizeZenTaoBaseUrl(url.href);
}

function parseCount(value: unknown): number | undefined {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  }
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

// 保留列表响应顶层的总数，供分页请求判断结束位置。
async function callTool(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  const block = records(result.content).find((item) => item.type === "text");
  let body: Record<string, unknown>;
  try {
    body = record(
      result.structuredContent ?? (typeof block?.text === "string" ? JSON.parse(block.text) : {}),
    );
  } catch {
    if (!result.isError) throw McpConnectionError.create("禅道 MCP 返回了无法识别的数据。");
    // Tool errors can contain credentials. Only reproduce known validation fields and bounds.
    const range = /^(pageSize|page) 必须在 (\d{1,6}) 到 (\d{1,6}) 之间[。.]?$/.exec(
      text(block?.text),
    );
    if (range) {
      throw McpConnectionError.create(
        `禅道 MCP（${name}）的 ${range[1]} 必须在 ${range[2]} 到 ${range[3]} 之间。`,
      );
    }
    body = {};
  }
  const data = record(body.data ?? body);
  const errorCode = text(body.code ?? body.error ?? data.code ?? data.error);
  if (errorCode === "MCP_AUTH_INVALID" || errorCode === "401") {
    throw McpConnectionError.create("禅道 MCP 授权已失效，请重新授权。", true);
  }
  if (
    result.isError ||
    body.ok === false ||
    data.ok === false ||
    [body.status, body.result, data.status, data.result].some(
      (value) => value === "fail" || value === "error",
    )
  ) {
    throw McpConnectionError.create(
      `禅道 MCP 无法完成操作（${name}），请检查当前账号权限或工具参数。`,
    );
  }
  const topTotal = parseCount(body.total);
  return topTotal === undefined ? data : { ...data, total: topTotal };
}

function parseId(value: string): number {
  const id = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(id) || id < 1) {
    throw McpConnectionError.create("禅道 Bug 或产品编号无效。");
  }
  return id;
}

function issueUrl(baseUrl: string, issueId: string, supplied?: unknown): string {
  const url = URL.parse(text(supplied));
  if (url && ["https:", "http:"].includes(url.protocol) && !url.username && !url.password) {
    return url.href;
  }
  return baseUrl ? buildZenTaoBugWebUrl(baseUrl, issueId) : "";
}

function summarize(
  bug: Record<string, unknown>,
  data: Record<string, unknown>,
  scopeId: string,
  baseUrl: string,
): PlatformIssueSummary {
  const key = text(bug.id);
  const status = text(bug.status);
  const createdAt = zenTaoTimestamp(text(bug.openedDate));
  const editedAt = zenTaoTimestamp(text(bug.lastEditedDate));
  const activatedAt = zenTaoTimestamp(text(bug.activatedDate));
  const moduleId = text(bug.module);
  const author = text(bug.openedBy);
  const assignee = text(bug.assignedTo);
  const users = record(data.users);
  const moduleName = text(bug.moduleName ?? record(data.modules)[moduleId]);
  return {
    key,
    displayKey: `#${key}`,
    scopeId: text(bug.product) || scopeId,
    scopeName: decodeHtmlEntities(text(data.productName ?? bug.productName)) || `产品 #${scopeId}`,
    title: decodeHtmlEntities(text(bug.title)),
    url: issueUrl(baseUrl, key, bug.url),
    moduleId: moduleId && moduleId !== "0" ? moduleId : null,
    moduleName: moduleName && moduleName !== "/" ? decodeHtmlEntities(moduleName) : null,
    severity: Number(text(bug.severity)) || null,
    priority: Number(text(bug.pri)) || null,
    status,
    statusLabel: text(bug.statusName) || zenTaoBugStatusLabel(status),
    confirmed: text(bug.confirmed) === "1",
    author: author ? cleanUserDisplayName(users[author], author) : null,
    assignee:
      assignee === "closed"
        ? "Closed"
        : assignee
          ? `${cleanUserDisplayName(users[assignee], assignee)} (${assignee})`
          : null,
    createdAt,
    updatedAt: editedAt && !editedAt.startsWith("0000-00-00") ? editedAt : createdAt,
    ...(activatedAt && !activatedAt.startsWith("0000-00-00")
      ? { reactivatedAt: activatedAt }
      : text(bug.activatedCount) === "0"
        ? { reactivatedAt: null }
        : {}),
  };
}

function downloadLinks(downloads: unknown): string[] {
  return records(downloads).flatMap((item) => {
    const url = URL.parse(text(item.downloadUrl ?? item.url));
    return url?.protocol === "https:" && !url.username && !url.password ? [url.href] : [];
  });
}

function evidenceFiles(data: Record<string, unknown>, bug: Record<string, unknown>) {
  type File = NonNullable<PlatformIssueDetail["evidenceFiles"]>[number];
  const files = new Map<string, File>();
  const add = (item: Record<string, unknown>, key: string, image = false) => {
    const url = text(item.downloadUrl ?? item.url);
    const id = text(item.fileId ?? item.id) || key;
    const filename = text(item.title ?? item.fileName ?? item.filename ?? item.name) || id;
    const extension = (text(item.extension) || filename.split(".").at(-1) || "").toLowerCase();
    const kind =
      image || /^(?:png|jpe?g|gif|webp|bmp|heic)$/.test(extension)
        ? "image"
        : /^(?:mp4|mov|webm|mkv|avi|m4v)$/.test(extension)
          ? "video"
          : /^(?:log|txt|zip|gz|tgz|tar|rar|7z|jsonl?|ips|crash|bz2|xz)$/.test(extension) ||
              /日志|log/i.test(filename)
            ? "log"
            : null;
    if (!kind) return;
    const previous = files.get(id);
    files.set(id, { id, filename, kind, url: url || previous?.url || null });
  };
  for (const collection of [bug.files, data.attachments]) {
    if (Array.isArray(collection)) {
      collection.forEach((value, index) => add(record(value), `file-${index + 1}`));
    } else {
      for (const [key, value] of Object.entries(record(collection))) add(record(value), key);
    }
  }
  const images = record(data.imageDownloads);
  for (const value of [
    ...records(images.steps),
    ...records(images.comments).flatMap((item) =>
      item.downloadUrl || item.url ? [item] : records(item.images ?? item.downloads ?? item),
    ),
  ]) {
    if (text(value.downloadUrl ?? value.url)) add(value, `image-${files.size + 1}`, true);
  }
  return [...files.values()];
}

async function saveAttachment(
  credentials: PlatformCredentials,
  link: string,
  destination: string,
  signal: AbortSignal,
  maxBytes = 100 * 1024 * 1024,
) {
  const url = URL.parse(link);
  if (
    !url ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    ![credentials.mcpUrl, credentials.baseUrl].some(
      (origin) => origin && URL.parse(origin)?.origin === url.origin,
    )
  ) {
    throw new Error("Invalid attachment origin");
  }
  const limit = Math.min(maxBytes, 100 * 1024 * 1024);
  const response = await mcpFetch(
    url,
    signal,
    60_000,
  )(url, {
    credentials: "omit",
    redirect: "error",
  });
  const body = response.body;
  if (
    !response.ok ||
    !body ||
    Number(response.headers.get("content-length")) > limit ||
    response.headers.get("content-type")?.includes("text/html")
  ) {
    await body?.cancel();
    throw new Error("Invalid attachment response");
  }
  const temporary = destination + ".part";
  const handle = await NodeFSP.open(temporary, "wx", 0o600).catch(async (error) => {
    await body.cancel();
    throw error;
  });
  try {
    let size = 0;
    await NodeStreamPromises.pipeline(
      body,
      async function* (chunks) {
        for await (const chunk of chunks) {
          size += chunk.length;
          if (size > limit) throw new Error("Attachment too large");
          yield chunk;
        }
      },
      handle.createWriteStream(),
      { signal },
    );
    if (!size) throw new Error("Empty attachment");
    await NodeFSP.rename(temporary, destination);
    return size;
  } finally {
    await handle.close();
    await NodeFSP.rm(temporary, { force: true });
  }
}

export function makeZenTaoPlatformPlugin(): IssuePlatformPlugin {
  return {
    kind: platform,
    descriptor,
    normalizeBaseUrl: normalizeZenTaoWebUrl,
    probeAndListScopes: ({ withClient }) =>
      withClient("zentao.probe", async (client) => {
        const names = new Set<string>();
        const cursors = new Set<string>();
        let nextCursor: string | undefined;
        do {
          const page = await client.listTools(
            nextCursor === undefined ? undefined : { cursor: nextCursor },
          );
          for (const tool of page.tools) names.add(tool.name);
          nextCursor = page.nextCursor;
          if (nextCursor !== undefined) {
            if (cursors.has(nextCursor) || cursors.size >= 100) {
              throw McpConnectionError.create("禅道 MCP 工具列表分页无效。");
            }
            cursors.add(nextCursor);
          }
        } while (nextCursor !== undefined);
        if (readTools.some((name) => !names.has(name))) {
          throw McpConnectionError.create("该 MCP 服务缺少禅道产品、搜索或详情工具。");
        }
        const scopes = new Map<string, { id: string; name: string }>();
        let totalPages: number | undefined;
        for (let page = 1; page <= (totalPages ?? 100); page += 1) {
          const products = await callTool(client, "list_products", { page, pageSize: maxPageSize });
          if (!isRecord(products.products)) {
            throw McpConnectionError.create("该 MCP 服务未返回兼容的禅道产品列表。");
          }
          const before = scopes.size;
          const pageEntries = entries(products.products);
          for (const scope of pageEntries) scopes.set(scope.id, scope);
          if (page === 1) {
            const totalCount = parseCount(products.total);
            const reported =
              totalCount !== undefined
                ? Math.ceil(totalCount / maxPageSize)
                : parseCount(record(products.pager).pageTotal);
            if (reported !== undefined && reported > 100) {
              throw McpConnectionError.create("禅道 MCP 产品列表超过可验证的分页范围。");
            }
            if (reported !== undefined && reported > 0) totalPages = reported;
          }
          if (pageEntries.length === 0) break;
          if (totalPages === undefined) {
            if (pageEntries.length < maxPageSize || before === scopes.size) break;
            if (page === 100)
              throw McpConnectionError.create("禅道 MCP 产品列表超过可验证的分页范围。");
          }
        }
        return {
          scopes: sortZenTaoScopesDesc([...scopes.values()]),
          writeActions: writeKinds.filter((kind) => names.has(writeTools[kind])),
        };
      }),
    listIssues: ({ credentials, scopeId, browseType, keyword, page, pageSize }) =>
      credentials.withClient("zentao.listIssues", async (client) => {
        const productID = parseId(scopeId);
        const unresolved = browseType === "unresolved";
        // 将界面和自动轮询需要的区间映射到禅道分页，先截取区间再做本地筛选。
        const offset = (page - 1) * pageSize;
        const limit = Math.min(pageSize, maxPageSize);
        const needle = keyword?.toLowerCase().trim() ?? "";
        const items: PlatformIssueSummary[] = [];
        const seenKeys = new Set<string>();
        let total = 0;
        for (let start = offset - (offset % limit); start <= offset + pageSize; start += limit) {
          const data = await callTool(client, "search_bugs", {
            productID,
            browseType: unresolved ? "all" : browseType,
            ...(unresolved
              ? { filters: [{ field: "status", operator: "=", value: "active" }] }
              : {}),
            page: start / limit + 1,
            pageSize: limit,
            orderBy: "id_desc",
          });
          if (!Array.isArray(data.bugs) && !isRecord(data.bugs)) {
            throw McpConnectionError.create("禅道 MCP 未返回兼容的 Bug 列表。");
          }
          const bugs = Array.isArray(data.bugs)
            ? records(data.bugs)
            : records(data.bugs).toSorted(
                (left, right) => (parseCount(right.id) ?? 0) - (parseCount(left.id) ?? 0),
              );
          // 没有总数且恰好满页时，多看一页，避免把当前页末尾当成列表末尾。
          if (start === offset + pageSize) {
            if (bugs.some((bug) => text(bug.id) && !seenKeys.has(text(bug.id)))) total += 1;
            break;
          }
          const reportedTotal = parseCount(data.total) ?? parseCount(record(data.pager).recTotal);
          if (reportedTotal !== undefined) {
            total = reportedTotal;
            if (offset >= reportedTotal || start >= reportedTotal) break;
          } else {
            total = start + bugs.length;
          }
          for (const bug of bugs.slice(Math.max(0, offset - start), offset + pageSize - start)) {
            const item = summarize(bug, data, scopeId, credentials.baseUrl);
            if (
              item.key &&
              !seenKeys.has(item.key) &&
              item.scopeId === scopeId &&
              (!needle ||
                [item.title, item.key, item.moduleName].some((value) =>
                  value?.toLowerCase().includes(needle),
                ))
            ) {
              seenKeys.add(item.key);
              items.push(item);
            }
          }
          for (const bug of bugs) seenKeys.add(text(bug.id));
          if (bugs.length < limit) break;
          if (
            reportedTotal !== undefined &&
            (start + limit >= reportedTotal || start + limit >= offset + pageSize)
          )
            break;
        }
        return {
          items,
          total,
          page,
          pageSize,
        };
      }),
    findIssueByKey: ({ credentials, issueKey }) =>
      credentials.withClient("zentao.findIssueByKey", async (client) => {
        const data = await callTool(client, "get_bug", { bugID: parseId(issueKey) });
        const bug = record(data.bug);
        const scopeId = text(bug.product);
        return text(bug.id) === issueKey && scopeId
          ? summarize(bug, data, scopeId, credentials.baseUrl)
          : null;
      }),
    getIssueDetail: ({ credentials, scopeId, issueKey }) =>
      credentials.withClient("zentao.getIssueDetail", async (client) => {
        const data = await callTool(client, "get_bug", { bugID: parseId(issueKey) });
        const bug = record(data.bug);
        const issue = summarize(bug, data, scopeId, credentials.baseUrl);
        if (issue.key !== issueKey || text(bug.product) !== scopeId) {
          throw McpConnectionError.create("禅道 MCP 返回的 Bug 或产品编号与请求不符。");
        }
        const stepsHtml = text(bug.steps);
        const actions = records(data.actions);
        let reactivatedAt = issue.reactivatedAt;
        for (const action of actions) {
          if (text(action.action).toLowerCase() !== "activated") continue;
          const date = zenTaoTimestamp(text(action.date));
          if (Date.parse(date) > (Date.parse(reactivatedAt ?? "") || 0)) reactivatedAt = date;
        }
        const builds = entries(data.builds);
        const modulePath = records(data.modulePath)
          .map((item) => text(item.name))
          .filter(Boolean);
        return {
          ...issue,
          ...(reactivatedAt ? { reactivatedAt } : {}),
          moduleName: modulePath.length ? modulePath.join(" / ") : issue.moduleName,
          stepsHtml,
          stepsMarkdown: zenTaoHtmlToMarkdown(stepsHtml, credentials.baseUrl, false),
          evidenceFiles: evidenceFiles(data, bug),
          imageUrls: downloadLinks(record(data.imageDownloads).steps),
          openedBuild: text(bug.openedBuild) || "trunk",
          availableBuilds: builds.length ? builds : [{ id: "trunk", name: "Trunk" }],
          availableUsers: entries(data.users)
            .slice(0, 200)
            .map(({ id, name }) => ({
              account: id,
              name: cleanUserDisplayName(name, id),
            })),
          comments: actions
            .map((action) => ({
              id: text(action.id) || "0",
              actor:
                text(action.actorName) ||
                cleanUserDisplayName(record(data.users)[text(action.actor)], text(action.actor)),
              action: text(action.action),
              createdAt: zenTaoTimestamp(text(action.date)),
              body: zenTaoHtmlToMarkdown(text(action.comment), credentials.baseUrl, false),
            }))
            .filter((action) => action.body || action.action !== "edited"),
        };
      }),
    downloadAttachment: Effect.fn("ZenTao.downloadAttachment")(function* ({
      credentials,
      issueKey,
      file,
      destination,
      maxBytes,
    }) {
      const link =
        file.url ||
        (yield* credentials.withClient("zentao.attachment", async (client) => {
          const data = await callTool(client, "bug_file_download", {
            bugId: parseId(issueKey),
            fileId: parseId(file.id),
          });
          return text(data.downloadUrl ?? data.url ?? record(data.download).url);
        }));
      return yield* Effect.tryPromise({
        try: (signal) => saveAttachment(credentials, link, destination, signal, maxBytes),
        catch: (cause) =>
          new IssueAutomationError({
            operation: "downloadAttachment",
            detail: "无法下载工单附件，请核对权限、下载来源及附件大小。",
            cause,
          }),
      });
    }),
    writeBack: ({ credentials, action }) =>
      credentials.withClient("zentao.writeBack", async (client) => {
        const tool = writeTools[action.kind];
        if (action.kind === "create") {
          if (action.assignedTo) {
            throw McpConnectionError.create("请在创建后通过禅道指派 Bug。");
          }
          const created = await callTool(client, tool, {
            productID: parseId(action.scopeId),
            ...(action.moduleId && action.moduleId !== "0"
              ? { moduleID: parseId(action.moduleId) }
              : {}),
            title: action.title,
            steps: markdownToZenTaoHtml(action.steps),
            openedBuild: action.openedBuild || "trunk",
            severity: action.severity ?? 3,
            pri: action.priority ?? 3,
            type: "codeerror",
          });
          const id = text(created.bugID ?? created.bugId ?? created.id ?? record(created.bug).id);
          const url = id ? issueUrl(credentials.baseUrl, id, created.url) : "";
          return {
            ok: true,
            ...(id ? { createdIssueKey: id } : {}),
            ...(url ? { createdIssueUrl: url } : {}),
          };
        }
        if (action.kind === "activate" && action.assignedTo) {
          throw McpConnectionError.create("请在激活后通过禅道指派 Bug。");
        }
        const bugID = parseId(action.issueKey);
        const comment = action.comment ? markdownToZenTaoHtml(action.comment) : undefined;
        await callTool(client, tool, {
          bugID,
          ...(comment ? { comment } : {}),
          ...((action.kind === "confirm" || action.kind === "resolve") && action.assignedTo
            ? { assignedTo: action.assignedTo }
            : {}),
          ...(action.kind === "resolve"
            ? {
                resolution: action.resolution,
                ...(action.resolution === "fixed"
                  ? { resolvedBuild: action.resolvedBuild || "trunk" }
                  : {}),
              }
            : {}),
        });
        return { ok: true };
      }),
  };
}
