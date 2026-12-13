#!/usr/bin/env node
import * as NodeCrypto from "node:crypto";
import * as NodeReadline from "node:readline";
import * as NodeUtil from "node:util";
import { MuseBridge } from "./bridge.ts";
import { BridgeError, connect } from "./t3.ts";

type Frame = {
  id?: number | string;
  method?: string;
  params?: { sessionId?: string; prompt?: { type: string }[] };
};

export function runMuseBridgeCli(argv: ReadonlyArray<string> = process.argv.slice(2)) {
  const { values } = NodeUtil.parseArgs({
    args: [...argv],
    options: {
      profile: { type: "string", default: "default" },
      consult: { type: "boolean", default: false },
      "separate-thread": { type: "boolean", default: false },
    },
  });
  const send = (body: object) =>
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...body }) + "\n");
  const sessions = new Map<string, MuseBridge>();
  let active: { sessionId: string; controller: AbortController } | undefined;
  async function prompt(
    id: string | number,
    sessionId: string,
    bridge: MuseBridge,
    params: Frame["params"],
  ) {
    const controller = new AbortController();
    active = { sessionId, controller };
    const { signal } = controller;
    try {
      if (params?.prompt?.some((p) => p.type !== "text"))
        throw new BridgeError("Muse 初版只接收纯文本，请移除附件。");
      const connection = await connect(signal);
      try {
        const text = await bridge.run({
          ...connection,
          profile: values.profile,
          consult: values.consult,
          shared: !values["separate-thread"],
          signal,
        });
        signal.throwIfAborted();
        send({
          method: "session/update",
          params: {
            sessionId,
            update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
          },
        });
        send({ id, result: { stopReason: "end_turn" } });
      } finally {
        void connection.close();
      }
    } catch (error) {
      if (signal.aborted) send({ id, result: { stopReason: "cancelled" } });
      else
        send({
          id,
          error: {
            code: -32603,
            message:
              error instanceof BridgeError
                ? error.message
                : "Muse 连接中断，请先在原网页核对发送状态。",
          },
        });
    } finally {
      active = undefined;
    }
  }
  const input = NodeReadline.createInterface({ input: process.stdin });
  input.on("line", (line) => {
    let frame: Frame;
    try {
      frame = JSON.parse(line);
    } catch {
      send({ id: null, error: { code: -32700, message: "Invalid JSON" } });
      return;
    }
    const { id, method, params } = frame;
    if (method === "session/cancel" && active && params?.sessionId === active.sessionId)
      active.controller.abort();
    if (id === undefined) return;
    switch (method) {
      case "initialize":
        send({
          id,
          result: {
            protocolVersion: 1,
            agentCapabilities: { sessionCapabilities: { resume: {} } },
            authMethods: [],
            agentInfo: { name: "muse-bridge", version: "0.1.0" },
          },
        });
        break;
      case "session/new": {
        const sessionId = NodeCrypto.randomUUID();
        sessions.set(sessionId, new MuseBridge());
        send({
          id,
          result: {
            sessionId,
            models: {
              currentModelId: "muse",
              availableModels: [{ modelId: "muse", name: "Muse" }],
            },
          },
        });
        break;
      }
      case "session/resume": {
        const sessionId = params?.sessionId;
        if (typeof sessionId !== "string" || !sessionId.trim() || active) {
          send({ id, error: { code: -32602, message: "缺少会话标识或上一轮尚未结束。" } });
          break;
        }
        // 旁聊绑定由下一轮的 T3 环境、实例和会话确定，恢复时不重放消息。
        if (!sessions.has(sessionId)) sessions.set(sessionId, new MuseBridge());
        send({ id, result: {} });
        break;
      }
      case "session/prompt": {
        const session = params?.sessionId;
        const bridge = session && sessions.get(session);
        if (!session || !bridge || active)
          send({ id, error: { code: -32600, message: "会话不可用或尚未完成上一轮。" } });
        else void prompt(id, session, bridge, params);
        break;
      }
      default:
        send({ id, error: { code: -32601, message: "Method not found" } });
    }
  });
  input.on("close", () => active?.controller.abort());
}

if (import.meta.main) runMuseBridgeCli();
