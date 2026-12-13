// oxlint-disable effecttsgo/node-builtin-import -- 独立 ACP 命令只依赖 Node，不引入工作区运行时。
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import { bindingKey, digest, sharedBindingKey, type Binding } from "./binding.ts";
import { musePage, type PageAction, type PageResult } from "./page.ts";
import { BridgeError, readTurn, type Call } from "./t3.ts";

type Status = {
  tabId: string | null;
  headless?: boolean;
  url: string | null;
  control?: { owner?: string; ownedByCaller: boolean; generation: number };
  tabs?: {
    tabId: string;
    profileId?: string;
    url?: string;
    owner?: string;
    ownedByCaller?: boolean;
  }[];
  profiles?: { id: string; name: string; incognito?: boolean }[];
};

type Target = { id: string; generation: number };

const uncertain =
  "发送结果待核对，请打开原旁聊查看。为防止重复发送，确认后请新建 X Code 会话继续。";
const noDesktop = "需要可确认的桌面浏览器。请使用已更新的 X Code 桌面端本机环境，未发送消息。";
const normal = (text: string) => text.replace(/\s+/g, " ").trim();

function readBinding(path: string): Binding | undefined {
  try {
    const record = JSON.parse(NodeFS.readFileSync(path, "utf8")) as Binding;
    if (
      !/^\/thread\/[\w-]+$/.test(record.path) ||
      record.pending !== false ||
      !record.anchor ||
      record.path === "/thread/new"
    )
      throw new BridgeError(uncertain);
    return record;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw new BridgeError(uncertain);
  }
}
function save(path: string, record: Binding) {
  const temp = path + "." + NodeCrypto.randomUUID();
  NodeFS.writeFileSync(temp, JSON.stringify(record), { mode: 0o600, flag: "wx" });
  NodeFS.renameSync(temp, path);
}
function isProcessAlive(pid: number) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}
async function withSharedLock<T>(
  root: string,
  lockFile: string,
  signal: AbortSignal,
  fn: () => Promise<T>,
): Promise<T> {
  NodeFS.mkdirSync(root, { recursive: true, mode: 0o700 });
  const nowMs = () => performance.timeOrigin + performance.now();
  const token = NodeCrypto.randomUUID();
  const payload = JSON.stringify({ pid: process.pid, at: nowMs(), token });
  const deadline = performance.now() + 240_000;
  while (true) {
    signal.throwIfAborted();
    try {
      NodeFS.writeFileSync(lockFile, payload, { mode: 0o600, flag: "wx" });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      try {
        const current = JSON.parse(NodeFS.readFileSync(lockFile, "utf8")) as {
          pid?: number;
          at?: number;
        };
        const stale =
          typeof current.at !== "number" ||
          nowMs() - current.at > 300_000 ||
          (typeof current.pid === "number" && !isProcessAlive(current.pid));
        if (stale) {
          NodeFS.rmSync(lockFile, { force: true });
          continue;
        }
      } catch {
        // 锁文件可能刚被释放或尚未写完，稍后重试。
      }
      if (performance.now() >= deadline)
        throw new BridgeError("另一个会话正在使用 Muse 主会话，等待超时，本轮未发送。");
      await NodeTimersPromises.setTimeout(500, undefined, { signal });
    }
  }
  try {
    return await fn();
  } finally {
    try {
      const current = JSON.parse(NodeFS.readFileSync(lockFile, "utf8")) as { token?: string };
      if (current.token === token) NodeFS.rmSync(lockFile, { force: true });
    } catch {
      // 忽略已清理的锁文件。
    }
  }
}
function canOperate(control: Status["control"]): control is NonNullable<Status["control"]> {
  return (
    !!control &&
    control.owner !== "human" &&
    (control.ownedByCaller || control.owner === "unclaimed")
  );
}

function verify(status: Status, profile: string, id: string | null, generation?: number) {
  if (status.headless !== false) throw new BridgeError(noDesktop);
  if (
    !id ||
    status.tabId !== id ||
    !canOperate(status.control) ||
    (generation !== undefined && status.control.generation !== generation) ||
    status.tabs?.find((t) => t.tabId === id)?.profileId !== profile
  )
    throw new BridgeError("标签页控制权或账号配置已改变，请核对原网页。");
  return status.control.generation;
}

export class MuseBridge {
  private tab: Target | undefined;
  private readonly root: string;
  constructor(
    root = NodePath.join(
      process.env.T3CODE_HOME || NodePath.join(NodeOS.homedir(), ".t3"),
      "muse-bridge",
    ),
  ) {
    this.root = root;
  }

  async run(input: {
    call: Call;
    threadId: string;
    profile: string;
    consult: boolean;
    shared?: boolean;
    signal: AbortSignal;
  }) {
    const { call, threadId, signal, consult } = input;
    const shared = input.shared ?? true;
    const turn = await readTurn(call, threadId, consult);
    const { environmentId } = await call<{ environmentId: string }>("t3_environment_read", {});
    if (!environmentId || !turn.instance) throw new BridgeError("无法确定当前环境与提供方。");
    const key = shared
      ? sharedBindingKey(environmentId, turn.instance)
      : bindingKey(environmentId, turn.instance, threadId);
    const file = NodePath.join(this.root, key + ".json");
    const request = digest(JSON.stringify([turn.runId, turn.messageId]));
    const execute = async () => {
      const binding = readBinding(file);
      if (binding?.request === request) throw new BridgeError("本轮已经发送，请查看原回复。");
      let status: Status;
      if (this.tab) {
        try {
          status = await call<Status>("preview_status", { tabId: this.tab.id });
        } catch {
          this.tab = undefined;
          status = await call<Status>("preview_status", {});
        }
      } else {
        status = await call<Status>("preview_status", {});
      }
      const profiles = (status.profiles ?? []).filter(
        (p) => !p.incognito && (p.id === input.profile || p.name === input.profile),
      );
      const selected = profiles[0];
      if (profiles.length !== 1 || !selected)
        throw new BridgeError("找不到唯一的持久化浏览器配置，请核对 --profile。");
      const profile = selected.id;
      if (binding && (binding.profile !== profile || binding.consult !== consult))
        throw new BridgeError("原会话绑定了其他浏览器配置或用途，请新建会话。");
      const path = binding?.path ?? "/thread/new";
      let tab =
        this.tab &&
        status.headless === false &&
        status.tabId === this.tab.id &&
        canOperate(status.control) &&
        status.control.generation === this.tab.generation &&
        status.tabs?.some((t) => t.tabId === this.tab!.id && t.profileId === profile)
          ? this.tab
          : undefined;
      if (!tab && binding) {
        const matches = status.tabs?.filter(
          (t) =>
            t.profileId === profile &&
            t.url === "https://muse.ai" + path &&
            (t.owner === "unclaimed" || (t.owner === "agent" && t.ownedByCaller)),
        );
        if (matches?.length === 1 && matches[0]) {
          const id = matches[0].tabId;
          const reclaimed = await call<Status>("preview_open", {
            tabId: id,
            reuseExistingTab: true,
            open: true,
          });
          tab = { id, generation: verify(reclaimed, profile, id) };
        }
      }
      if (!tab) {
        this.tab = undefined;
        const opened = await call<Status>("preview_open", {
          profileId: profile,
          reuseExistingTab: false,
          open: true,
        });
        verify(opened, profile, opened.tabId);
        const id = opened.tabId!;
        const navigated = await call<Status>("preview_navigate", {
          tabId: id,
          url: "https://muse.ai" + path,
        });
        tab = { id, generation: verify(navigated, profile, id) };
      }

      const target = tab;
      const revealForUser = async () => {
        await call<Status>("preview_open", {
          tabId: target.id,
          reuseExistingTab: true,
          open: true,
        }).catch(() => undefined);
      };
      const evaluate = async (action: PageAction) => {
        signal.throwIfAborted();
        const expression = "(" + musePage.toString() + ")(" + JSON.stringify(action) + ")";
        if (expression.length > 64000) throw new BridgeError("消息过长，请拆分后再发送。");
        const { value } = await call<{ value: PageResult }>("preview_evaluate", {
          tabId: target.id,
          expression,
        });
        if (value.kind === "error") {
          if (value.error.includes("登录") || value.error.includes("验证")) {
            await revealForUser();
          }
          throw new BridgeError(value.error);
        }
        return value;
      };
      const poll = async (action: PageAction, timeout: number) => {
        const start = performance.now();
        let until = start + timeout;
        let lastWait: Extract<PageResult, { kind: "wait" }>;
        do {
          const result = await evaluate(action);
          if (result.kind !== "wait") return result;
          lastWait = result;
          if (action.action === "inspect" && lastWait.generating) until = start + 180000;
          await NodeTimersPromises.setTimeout(action.action === "send" ? 100 : 500, undefined, {
            signal,
          });
        } while (performance.now() < until);
        if (action.action === "inspect" && lastWait.generating)
          throw new BridgeError("等待网页端回复超时，本轮未发送。请核对原旁聊。");
        const detail = `（${lastWait.reason}）`;
        throw new BridgeError(`未找到就绪的 Muse 页面${detail}，请检查登录、网络和网页布局。`);
      };
      const ready = await poll(
        {
          path,
          ...(binding?.anchor ? { anchor: binding.anchor } : {}),
          ...(shared ? { shared: true } : {}),
          action: "inspect",
        },
        30000,
      );
      if (ready.kind !== "ready") throw new BridgeError("旁聊未就绪。");
      this.tab = target;
      const anchor = ready.anchor;
      if (binding && !anchor) throw new BridgeError("无法确认原旁聊末尾，本轮未发送。");
      const base = { path, ...(anchor ? { anchor } : {}) };
      const check = async (expectedPath: string) => {
        const current = await call<Status>("preview_status", { tabId: target.id });
        verify(current, profile, target.id, target.generation);
        const url = current.url && URL.parse(current.url);
        if (!url || url.origin !== "https://muse.ai" || url.pathname !== expectedPath)
          throw new BridgeError("当前页面已变化，请核对 Muse 旁聊。");
      };
      await check(path);
      const message = { ...base, documentId: ready.documentId, text: turn.text };
      const filled = await evaluate({ ...message, action: "fill" });
      if (filled.kind !== "filled") throw new BridgeError("输入框未就绪，未发送。");
      let readyToSend: PageResult;
      try {
        readyToSend = await poll({ ...message, action: "readyToSend" }, 4000);
      } catch {
        await revealForUser();
        readyToSend = await poll({ ...message, action: "readyToSend" }, 5000);
      }
      if (readyToSend.kind !== "readyToSend") throw new BridgeError("发送按钮未就绪，未发送。");
      await check(path);
      signal.throwIfAborted();
      NodeFS.mkdirSync(this.root, { recursive: true, mode: 0o700 });
      const record = {
        profile,
        consult,
        ...(shared ? { shared: true } : {}),
        path,
        request,
        pending: true,
        ...(anchor ? { anchor } : {}),
      };
      save(file, record);
      try {
        const sent = await poll({ ...message, action: "send" }, 3000);
        if (sent.kind !== "sent") throw new BridgeError(uncertain);
        const read = {
          ...base,
          action: "read" as const,
          newThread: !binding,
          documentId: ready.documentId,
        };
        const reply = await poll(read, 180000);
        if (reply.kind !== "reply") throw new BridgeError(uncertain);
        let text = reply.piece;
        let user = reply.userText;
        for (let offset = 4000; offset < Math.max(reply.length, reply.userLength); offset += 4000) {
          const part = await evaluate({ ...read, offset });
          if (
            part.kind !== "reply" ||
            part.path !== reply.path ||
            part.assistantId !== reply.assistantId ||
            part.userId !== reply.userId ||
            part.length !== reply.length ||
            part.userLength !== reply.userLength
          )
            throw new BridgeError(uncertain);
          text += part.piece;
          user += part.userText;
        }
        if (normal(user) !== normal(turn.text) || text.length !== reply.length)
          throw new BridgeError(uncertain);
        await check(reply.path);
        signal.throwIfAborted();
        save(file, {
          ...record,
          path: reply.path,
          anchor: reply.assistantId,
          pending: false,
          ...(shared
            ? {}
            : {
                historyStart: binding?.historyStart ?? binding?.anchor ?? reply.assistantId,
                ...(anchor && {
                  localTurns: [
                    ...(binding?.localTurns ?? []),
                    { after: anchor, end: reply.assistantId },
                  ],
                }),
              }),
        });
        return text + (reply.rich ? "\n\n（包含富内容，请展开 Muse 原网页查看。）" : "");
      } catch (error) {
        if (error instanceof BridgeError && error.message !== uncertain)
          throw new BridgeError(error.message + " " + uncertain);
        throw new BridgeError(uncertain);
      }
    };
    return shared
      ? withSharedLock(this.root, NodePath.join(this.root, key + ".lock"), signal, execute)
      : execute();
  }
}
