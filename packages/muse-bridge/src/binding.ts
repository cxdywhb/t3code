import * as NodeCrypto from "node:crypto";

export const digest = (text: string) => NodeCrypto.createHash("sha256").update(text).digest("hex");

export const bindingKey = (environmentId: string, providerId: string, threadId: string) =>
  digest(JSON.stringify([environmentId, providerId, threadId]));

export const sharedBindingKey = (environmentId: string, providerId: string) =>
  digest(JSON.stringify([environmentId, providerId, "shared"]));

export interface Binding {
  profile: string;
  consult: boolean;
  shared?: boolean;
  path: string;
  anchor?: string;
  request: string;
  pending: boolean;
  historyStart?: string;
  // 区间左开右闭，包含已由 X Code 记录的用户消息和所有助手消息。
  localTurns?: { after: string; end: string }[];
}
