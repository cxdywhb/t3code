// oxlint-disable-next-line effecttsgo/extends-native-error -- 仅向用户返回独立 ACP 命令预定义的错误信息。
export class BridgeError extends Error {}

export type Call = <T>(tool: string, args: object) => Promise<T>;

type Envelope = {
  id?: number;
  result?: {
    protocolVersion?: string;
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
};

export async function connect(signal: AbortSignal) {
  const endpoint = process.env.T3_ACP_MCP_ENDPOINT;
  const authorization = process.env.T3_ACP_MCP_AUTHORIZATION;
  const threadId = process.env.T3CODE_THREAD_ID;
  if (
    !endpoint ||
    !authorization ||
    !threadId ||
    !/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(:\d+)?\/mcp$/.test(endpoint)
  ) {
    throw new BridgeError("请在本机 X Code 中使用本地 ACP 命令，并开启会话内 MCP。");
  }
  const post = fetch.bind(globalThis, endpoint);
  const headers = new Headers({
    authorization,
    accept: "application/json, text/event-stream",
    "content-type": "application/json",
  });
  let next = 0;
  async function close() {
    if (headers.has("mcp-session-id")) {
      await post({
        method: "DELETE",
        headers,
        redirect: "error",
        signal: AbortSignal.timeout(2000),
      })
        .then((r) => r.body?.cancel())
        .catch(() => undefined);
    }
  }
  async function request(method: string, params: object, notify = false) {
    const id = notify ? undefined : ++next;
    const response = await post({
      method: "POST",
      headers,
      redirect: "error",
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      signal: AbortSignal.any([
        signal,
        AbortSignal.timeout(method === "tools/call" ? 45000 : 10000),
      ]),
    });
    const session = response.headers.get("mcp-session-id");
    if (session) headers.set("mcp-session-id", session);
    if (!response.ok) throw new BridgeError("T3 会话连接失败，请检查会话权限。");
    if (notify) {
      await response.body?.cancel();
      return;
    }
    const raw = await response.text();
    const frames = response.headers.get("content-type")?.includes("text/event-stream")
      ? raw
          .split(/\r?\n/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).trim())
          .filter(Boolean)
      : [raw];
    const frame = frames.map((line) => JSON.parse(line) as Envelope).find((item) => item.id === id);
    if (!frame?.result) throw new BridgeError("T3 未返回请求结果，请检查会话连接。");
    return frame.result;
  }
  const call: Call = async <T>(name: string, args: object) => {
    const result = await request("tools/call", { name, arguments: args });
    if (!result || result.isError) {
      const rawDetail = result?.content
        ?.map((item) => item.text?.trim())
        .filter(Boolean)
        .join(" ")
        .slice(0, 160);
      const suffix = rawDetail ? `（${rawDetail}）` : "";
      throw new BridgeError(
        name.startsWith("preview_")
          ? `无法操作浏览器${suffix}，请检查 Agent 浏览器访问、桌面窗口和标签页控制权。`
          : `无法读取当前 T3 任务${suffix}，请检查会话权限。`,
      );
    }
    return (result.structuredContent ?? JSON.parse(result.content?.[0]?.text ?? "null")) as T;
  };
  try {
    const init = await request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "muse-bridge", version: "0.1.0" },
    });
    if (init?.protocolVersion) headers.set("mcp-protocol-version", init.protocolVersion);
    await request("notifications/initialized", {}, true);
    return { threadId, call, close };
  } catch (error) {
    await close();
    throw error;
  }
}

interface Item {
  visibility: string;
  sourceThreadId: string;
  itemId: string;
  type: string;
  messageId: string | null;
  runId: string | null;
  createdBy: string;
  creationSource: string;
  senderThreadId?: string;
  text: string | null;
  textTruncated: boolean;
  nextTextOffset?: number;
}
interface Page {
  thread: {
    threadId: string;
    projectId: string;
    providerInstanceId: string;
    activeRunId: string | null;
  };
  items: Item[];
}

export async function readTurn(call: Call, threadId: string, consult: boolean) {
  const read = (args: object) =>
    call<Page>("t3_thread_read", { threadId, view: "messages", maxCharsPerItem: 20000, ...args });
  const { thread, items } = await read({});
  const runId = thread.activeRunId;
  const matches = items.filter(
    (item) =>
      item.visibility === "local" &&
      item.sourceThreadId === threadId &&
      item.type === "user_message" &&
      item.runId === runId,
  );
  const first = matches[0];
  if (
    !runId ||
    thread.threadId !== threadId ||
    matches.length !== 1 ||
    !first?.messageId ||
    !first.text
  )
    throw new BridgeError("无法唯一定位当前轮次的文字，未发送。");
  if (
    consult &&
    first.createdBy === "agent" &&
    first.creationSource === "mcp" &&
    first.senderThreadId
  ) {
    const source = await call<Page>("t3_thread_read", {
      threadId: first.senderThreadId,
      limit: 1,
      maxCharsPerItem: 1,
    });
    if (
      source.thread.threadId !== first.senderThreadId ||
      !thread.projectId ||
      source.thread.projectId !== thread.projectId ||
      !source.thread.providerInstanceId ||
      source.thread.providerInstanceId === thread.providerInstanceId
    )
      throw new BridgeError("咨询仅接受同一项目的其他提供方。");
  } else if (first.createdBy !== "user" || !["web", "mobile"].includes(first.creationSource)) {
    throw new BridgeError("仅接受用户直聊。Agent 请在同一项目使用单独配置的咨询实例。");
  }
  let text = first.text;
  let current = first;
  while (current.textTruncated) {
    const offset = current.nextTextOffset;
    if (text.length >= 48000) throw new BridgeError("消息过长，请拆分后再发送。");
    if (!offset || offset !== text.length) throw new BridgeError("消息分页不完整，未发送。");
    const page = await read({ itemId: first.itemId, textOffset: offset });
    const part = page.items[0];
    if (
      page.thread.threadId !== threadId ||
      page.thread.activeRunId !== runId ||
      part?.runId !== runId ||
      part?.itemId !== first.itemId ||
      part.messageId !== first.messageId ||
      !part.text
    )
      throw new BridgeError("读取期间消息已变更，未发送。");
    text += part.text;
    current = part;
  }
  if (!text.trim() || text.length > 48000)
    throw new BridgeError("初版仅支持 1 至 48000 字符的纯文本消息。");
  return {
    text: text.replaceAll("\r\n", "\n"),
    runId,
    messageId: first.messageId,
    instance: thread.providerInstanceId,
  };
}
