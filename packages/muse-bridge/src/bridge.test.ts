// oxlint-disable effecttsgo/node-builtin-import -- 验证独立进程重启时实际读取的本地绑定。
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { MuseBridge } from "./bridge.ts";
import { readMuseHistory } from "./historyPage.ts";
import { musePage } from "./page.ts";
import { readTurn, type Call } from "./t3.ts";

it("新 ACP 进程可恢复旧会话，恢复本身不触发发送", () => {
  const sessionId = "existing-session";
  const frames = [
    { method: "initialize", params: { protocolVersion: 1 } },
    { method: "session/resume", params: { sessionId, cwd: process.cwd(), mcpServers: [] } },
    { method: "session/prompt", params: { sessionId, prompt: [{ type: "image" }] } },
  ];
  const input =
    frames.map((frame, id) => JSON.stringify({ jsonrpc: "2.0", id, ...frame })).join("\n") + "\n";
  const output = NodeChildProcess.execFileSync(
    process.execPath,
    [NodePath.join(import.meta.dirname, "main.ts")],
    {
      input,
      encoding: "utf8",
      env: {},
    },
  );
  expect(
    output
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line)),
  ).toMatchObject([
    { id: 0, result: { agentCapabilities: { sessionCapabilities: { resume: {} } } } },
    { id: 1, result: {} },
    { id: 2, error: { message: expect.stringContaining("纯文本") } },
  ]);
});

it("发送前等待网页问答结束，再以最新回复为界，写入期间不再移动边界", () => {
  const path = "/thread/test";
  const editor = { value: "", getBoundingClientRect: () => ({ width: 200, height: 40 }) };
  const row = (messageRole: string, messageId: string, busy = false) => ({
    dataset: { messageRole, messageId },
    innerText: "",
    querySelector: (selector: string) => (selector.includes(`[aria-busy="${busy}"]`) ? {} : null),
  });
  const rows = [row("assistant", "old"), row("user", "manual")];
  vi.stubGlobal("location", { origin: "https://muse.ai", pathname: path });
  vi.stubGlobal("document", {
    querySelectorAll: () => rows,
    querySelector: (selector: string) => {
      if (selector.startsWith("textarea")) return editor;
      if (selector === "[data-hatch-composer-chrome]") return { querySelector: () => null };
      return null;
    },
  });
  try {
    const inspect = () => musePage({ action: "inspect", path, anchor: "old" });
    expect(inspect()).toMatchObject({ kind: "wait", generating: true });
    rows.push(row("assistant", "partial", true));
    expect(inspect()).toMatchObject({ kind: "wait", generating: true });
    rows.pop();
    rows.push(row("assistant", "part1"), row("assistant", "part2"));
    expect(inspect()).toMatchObject({ kind: "ready", anchor: "part2" });
    editor.value = "草稿";
    expect(inspect()).toMatchObject({ kind: "error", error: expect.stringContaining("草稿") });
    editor.value = "";
    rows.push(row("user", "another"));
    expect(musePage({ path, action: "fill", anchor: "part2", text: "下一轮" })).toMatchObject({
      kind: "error",
      error: expect.stringContaining("末尾发生变化"),
    });
    rows.shift();
    rows.push(row("assistant", "unrelated"));
    expect(inspect()).toMatchObject({ kind: "wait", reason: expect.stringContaining("历史消息") });
  } finally {
    vi.unstubAllGlobals();
  }
});

it("等待助手生成时的临时节点，但遇到另一条用户消息即停止", () => {
  const path = "/thread/test";
  const rows = [{ dataset: { messageRole: "user", messageId: "first" } }, { dataset: {} }];
  vi.stubGlobal("location", { origin: "https://muse.ai", pathname: path });
  vi.stubGlobal("document", { querySelector: () => null, querySelectorAll: () => rows });
  try {
    expect(musePage({ path, action: "read" })).toMatchObject({ kind: "wait" });
    rows.push({ dataset: { messageRole: "user", messageId: "second" } });
    expect(musePage({ path, action: "read" })).toMatchObject({
      kind: "error",
      error: expect.stringContaining("其他消息插入"),
    });
  } finally {
    vi.unstubAllGlobals();
  }
});

it("同步网页上已完成的问答，跨过左侧已记录的轮次，并在生成中保留游标", () => {
  const path = "/thread/test";
  const row = (messageRole: string, messageId: string, innerText: string, busy = false) => ({
    dataset: { messageRole, messageId },
    innerText,
    querySelector: (selector: string) => {
      if (selector.includes(`[aria-busy="${busy}"]`)) return {};
      if (selector.includes("data-hatch-assistant-message-body")) {
        return {
          innerText,
          querySelectorAll: () => (messageId === "web-answer-3" ? [] : [{ innerText }]),
        };
      }
      return null;
    },
    querySelectorAll: () => [{ innerText }],
  });
  const rows = [
    row("assistant", "start", "已记录"),
    row("user", "web-1", "网页提问"),
    row("assistant", "web-answer-1", "网页回答第一段"),
    row("assistant", "web-answer-2", "网页回答第二段"),
    row("user", "local", "左侧提问"),
    row("assistant", "local-answer", "左侧回答"),
    row("user", "web-2", "新一轮提问"),
    row("assistant", "web-answer-3", "新一轮回答", true),
  ];
  vi.stubGlobal("location", { origin: "https://muse.ai", pathname: path });
  vi.stubGlobal("document", { querySelector: () => null, querySelectorAll: () => rows });
  try {
    const localTurns = [{ after: "web-answer-2", end: "local-answer" }];
    const read = (cursor: string) => readMuseHistory({ path, cursor, localTurns });
    expect(read("start")).toEqual({
      cursor: "local-answer",
      rounds: [{ id: "web-1", question: "网页提问", answer: "网页回答第一段\n\n网页回答第二段" }],
    });
    expect(read("local-answer")).toEqual({ cursor: "local-answer", rounds: [] });
    rows[7] = row("assistant", "web-answer-3", "新一轮回答");
    expect(read("local-answer")).toEqual({
      cursor: "web-answer-3",
      rounds: [{ id: "web-2", question: "新一轮提问", answer: "新一轮回答" }],
    });
    expect(read("web-answer-3")).toEqual({ cursor: "web-answer-3", rounds: [] });
    expect(read("unloaded")).toBeNull();
    expect(readMuseHistory({ path: "/thread/other", cursor: "start", localTurns })).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});

const thread = {
  threadId: "target",
  activeRunId: "now",
  providerInstanceId: "muse",
  projectId: "p",
};
const message = {
  visibility: "local",
  sourceThreadId: thread.threadId,
  type: "user_message",
  messageId: "m",
  itemId: "i",
  runId: thread.activeRunId,
  createdBy: "user",
  creationSource: "web",
  text: "仅发送本轮",
  textTruncated: false,
};

it("只拼接当前轮次的本地正文，分页期间切换轮次或出现多个候选时拒绝外发", async () => {
  const first = { ...message, textTruncated: true, nextTextOffset: message.text.length };
  const items = [
    { ...message, visibility: "inherited", text: "上游私密信息" },
    { ...message, runId: "previous", text: "往轮信息" },
    first,
  ];
  let activeRunId = thread.activeRunId;
  const call: Call = async <T>(_tool: string, args: object) => {
    if (!("itemId" in args)) return { thread, items } as T;
    expect(args).toMatchObject({ itemId: first.itemId, textOffset: first.nextTextOffset });
    return { thread: { ...thread, activeRunId }, items: [{ ...message, text: "的正文" }] } as T;
  };
  await expect(readTurn(call, thread.threadId, false)).resolves.toMatchObject({
    text: "仅发送本轮的正文",
  });
  activeRunId = "changed";
  await expect(readTurn(call, thread.threadId, false)).rejects.toThrow("已变更");
  items.push(first);
  await expect(readTurn(call, thread.threadId, false)).rejects.toThrow("唯一定位");
});

it("Agent 消息必须能追溯到同一项目的其他实例，且只能进入专用咨询会话", async () => {
  let sender = { ...thread, threadId: "source", providerInstanceId: "coder" };
  const item = {
    ...message,
    createdBy: "agent",
    creationSource: "mcp",
    senderThreadId: sender.threadId,
  };
  const call: Call = async <T>(_tool: string, args: object) =>
    ("threadId" in args && args.threadId === sender.threadId
      ? { thread: sender, items: [] }
      : { thread, items: [item] }) as T;
  await expect(readTurn(call, thread.threadId, false)).rejects.toThrow("用户直聊");
  await expect(readTurn(call, thread.threadId, true)).resolves.toMatchObject({ text: item.text });
  sender = { ...sender, projectId: "other" };
  await expect(readTurn(call, thread.threadId, true)).rejects.toThrow("同一项目");
  sender = { ...thread, threadId: "source" };
  await expect(readTurn(call, thread.threadId, true)).rejects.toThrow("其他提供方");
});

it("桌面与配置必须可验证，点击后断线即使重启或换轮也不重复发送", async () => {
  using root = NodeFS.mkdtempDisposableSync(NodePath.join(NodeOS.tmpdir(), "muse-"));
  let headless: boolean | undefined;
  const tab = { tabId: "tab", profileId: "default" };
  const status = {
    tabId: tab.tabId,
    url: "https://muse.ai/thread/new",
    tabs: [tab],
    profiles: [{ id: "default", name: "工作" }],
    control: { owner: "agent", ownedByCaller: true, generation: 1 },
  };
  const item = { ...message };
  let evaluations = 0;
  const call: Call = async <T>(tool: string) => {
    if (tool === "t3_thread_read") return { thread, items: [item] } as T;
    if (tool === "t3_environment_read") return { environmentId: "env" } as T;
    if (tool !== "preview_evaluate") return { ...status, headless } as T;
    evaluations++;
    if (evaluations === 1) return { value: { kind: "ready", documentId: 1 } } as T;
    if (evaluations === 2) return { value: { kind: "filled" } } as T;
    if (evaluations === 3) return { value: { kind: "readyToSend" } } as T;
    throw new Error("发送时连接中断");
  };
  const run = (profile = "default") =>
    new MuseBridge(root.path).run({
      call,
      threadId: thread.threadId,
      profile,
      consult: false,
      signal: new AbortController().signal,
    });
  await expect(run()).rejects.toThrow("桌面浏览器");
  headless = true;
  await expect(run()).rejects.toThrow("桌面浏览器");
  headless = false;
  await expect(run("个人")).rejects.toThrow("唯一的持久化浏览器配置");
  status.profiles.push({ id: "second", name: "工作" });
  await expect(run("工作")).rejects.toThrow("唯一的持久化浏览器配置");
  tab.profileId = "other";
  await expect(run()).rejects.toThrow("账号配置");
  expect(evaluations).toBe(0);
  tab.profileId = "default";
  status.control = { owner: "human", ownedByCaller: true, generation: 2 };
  await expect(run()).rejects.toThrow("控制权");
  expect(evaluations).toBe(0);
  status.control = { owner: "unclaimed", ownedByCaller: false, generation: 3 };
  await expect(run()).rejects.toThrow("待核对");
  item.messageId = "next";
  await expect(run()).rejects.toThrow("待核对");
  expect(evaluations).toBe(4);
  const [binding] = NodeFS.readdirSync(root.path);
  expect(NodeFS.readFileSync(NodePath.join(root.path, binding!), "utf8")).not.toContain(item.text);
});

it("默认共用主会话：不同 X Code 会话复用同一个 Muse 路径，长会话旧锚点不在页面上也可续聊，且并发按锁排队", async () => {
  using root = NodeFS.mkdtempDisposableSync(NodePath.join(NodeOS.tmpdir(), "muse-shared-"));
  const navigatedUrls: string[] = [];
  let currentUrl = "https://muse.ai/thread/new";
  let turnIndex = 0;
  let activeSenders = 0;
  let maxConcurrentSenders = 0;
  let releaseFirstSend: (() => void) | undefined;
  const firstSendStarted = new Promise<void>((resolve) => {
    releaseFirstSend = resolve;
  });
  let finishFirstSend: (() => void) | undefined;
  const firstSendGate = new Promise<void>((resolve) => {
    finishFirstSend = resolve;
  });

  const makeCall = (threadId: string, text: string, msgId: string): Call => {
    const localThread = { ...thread, threadId, activeRunId: `run-${msgId}` };
    const localItem = {
      ...message,
      sourceThreadId: threadId,
      runId: localThread.activeRunId,
      messageId: msgId,
      text,
    };
    return async <T>(tool: string, args: object) => {
      if (tool === "t3_thread_read") return { thread: localThread, items: [localItem] } as T;
      if (tool === "t3_environment_read") return { environmentId: "env" } as T;
      if (tool === "preview_open") {
        return {
          tabId: `tab-${threadId}`,
          headless: false,
          url: currentUrl,
          tabs: [{ tabId: `tab-${threadId}`, profileId: "default", url: currentUrl }],
          profiles: [{ id: "default", name: "Default" }],
          control: { owner: "agent", ownedByCaller: true, generation: 1 },
        } as T;
      }
      if (tool === "preview_navigate") {
        currentUrl = (args as { url: string }).url;
        navigatedUrls.push(currentUrl);
        return {
          tabId: `tab-${threadId}`,
          headless: false,
          url: currentUrl,
          tabs: [{ tabId: `tab-${threadId}`, profileId: "default", url: currentUrl }],
          profiles: [{ id: "default", name: "Default" }],
          control: { owner: "agent", ownedByCaller: true, generation: 1 },
        } as T;
      }
      if (tool === "preview_status") {
        return {
          tabId: `tab-${threadId}`,
          headless: false,
          url: currentUrl,
          tabs: [{ tabId: `tab-${threadId}`, profileId: "default", url: currentUrl }],
          profiles: [{ id: "default", name: "Default" }],
          control: { owner: "agent", ownedByCaller: true, generation: 1 },
        } as T;
      }
      if (tool === "preview_evaluate") {
        const expr = (args as { expression: string }).expression;
        if (expr.includes('"action":"inspect"')) {
          return {
            value: {
              kind: "ready",
              documentId: 1,
              anchor:
                currentUrl === "https://muse.ai/thread/new" ? undefined : `latest-${turnIndex}`,
            },
          } as T;
        }
        if (expr.includes('"action":"fill"')) return { value: { kind: "filled" } } as T;
        if (expr.includes('"action":"readyToSend"')) return { value: { kind: "readyToSend" } } as T;
        if (expr.includes('"action":"send"')) {
          activeSenders++;
          maxConcurrentSenders = Math.max(maxConcurrentSenders, activeSenders);
          if (msgId === "m1") {
            releaseFirstSend?.();
            await firstSendGate;
          }
          currentUrl = "https://muse.ai/thread/shared-main";
          return { value: { kind: "sent" } } as T;
        }
        if (expr.includes('"action":"read"')) {
          turnIndex++;
          activeSenders--;
          const replyText = `reply-${msgId}`;
          return {
            value: {
              kind: "reply",
              path: "/thread/shared-main",
              userId: `u-${turnIndex}`,
              assistantId: `a-${turnIndex}`,
              userText: text,
              userLength: text.length,
              piece: replyText,
              length: replyText.length,
              rich: false,
            },
          } as T;
        }
      }
      throw new Error(`Unexpected tool ${tool}`);
    };
  };

  const firstRun = new MuseBridge(root.path).run({
    call: makeCall("thread-a", "第一条", "m1"),
    threadId: "thread-a",
    profile: "default",
    consult: false,
    signal: new AbortController().signal,
  });
  await firstSendStarted;
  const secondRun = new MuseBridge(root.path).run({
    call: makeCall("thread-b", "第二条", "m2"),
    threadId: "thread-b",
    profile: "default",
    consult: false,
    signal: new AbortController().signal,
  });
  await Promise.resolve();
  expect(activeSenders).toBe(1);
  finishFirstSend?.();
  const [r1, r2] = await Promise.all([firstRun, secondRun]);

  expect([r1, r2].toSorted()).toEqual(["reply-m1", "reply-m2"]);
  expect(maxConcurrentSenders).toBe(1);
  expect(navigatedUrls).toEqual([
    "https://muse.ai/thread/new",
    "https://muse.ai/thread/shared-main",
  ]);
  const files = NodeFS.readdirSync(root.path).filter((f) => f.endsWith(".json"));
  expect(files).toHaveLength(1);

  // 长会话中旧锚点已滚出 DOM 时，shared 模式仍能以当前最新助手消息为锚点就绪。
  const editor = { value: "", getBoundingClientRect: () => ({ width: 200, height: 40 }) };
  const rows = [
    {
      dataset: { messageRole: "assistant", messageId: "recent-only" },
      innerText: "",
      querySelector: (selector: string) => (selector.includes('[aria-busy="false"]') ? {} : null),
    },
  ];
  vi.stubGlobal("location", { origin: "https://muse.ai", pathname: "/thread/shared-main" });
  vi.stubGlobal("document", {
    querySelectorAll: () => rows,
    querySelector: (selector: string) => {
      if (selector.startsWith("textarea")) return editor;
      if (selector === "[data-hatch-composer-chrome]") return { querySelector: () => null };
      return null;
    },
  });
  try {
    expect(
      musePage({
        action: "inspect",
        path: "/thread/shared-main",
        anchor: "scrolled-away-anchor",
        shared: true,
      }),
    ).toMatchObject({ kind: "ready", anchor: "recent-only" });
  } finally {
    vi.unstubAllGlobals();
  }
});
