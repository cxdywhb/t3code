import * as Schema from "effect/Schema";

export const FEISHU_BASE_TASK_ID_PREFIX = "scheduled-task:feishu-base:";

export const FeishuBaseFormQuestionId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_-]{1,128}$/),
);
export const FeishuBaseFormQuestion = Schema.Struct({
  id: FeishuBaseFormQuestionId,
  title: Schema.String,
  type: Schema.String,
  required: Schema.Boolean,
  conditional: Schema.Boolean,
});
export const FeishuBaseForm = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
  baseUrl: Schema.String,
  tableId: Schema.NullOr(Schema.String.check(Schema.isPattern(/^tbl[A-Za-z0-9]{1,125}$/))),
  questions: Schema.Array(FeishuBaseFormQuestion),
});
export type FeishuBaseForm = typeof FeishuBaseForm.Type;
export const FeishuBaseFormInput = Schema.Struct({
  url: Schema.String.check(Schema.isMaxLength(2048)),
});
export const FeishuBaseFormResult = Schema.Union([
  Schema.Struct({ status: Schema.Literal("ready"), form: FeishuBaseForm }),
  Schema.Struct({
    status: Schema.Literal("unavailable"),
    reason: Schema.Literals(["invalid_link", "connector_unavailable", "read_failed"]),
  }),
]);
export type FeishuBaseFormResult = typeof FeishuBaseFormResult.Type;

// 只接受飞书表单分享地址，查询用分享 token，保存用去掉查询参数的原始链接。
export function feishuBaseFormLink(value: string) {
  const url = URL.parse(value.trim());
  if (
    !url ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    !/(^|\.)(feishu\.cn|larksuite\.com)$/.test(url.hostname)
  ) {
    return null;
  }
  const match = /^\/share\/base\/form\/([A-Za-z0-9_-]{1,160})\/?$/.exec(url.pathname);
  const token = match?.[1];
  return token
    ? { token, origin: url.origin, url: `${url.origin}/share/base/form/${token}` }
    : null;
}

export const FeishuBaseConnectionInput = Schema.Union([
  Schema.Struct({
    action: Schema.Literals(["status", "connect", "enable_funnel", "disable_funnel"]),
  }),
  Schema.Struct({
    action: Schema.Literal("add_app"),
    appId: Schema.String.check(Schema.isPattern(/^cli_[A-Za-z0-9]{1,100}$/)),
    secret: Schema.RedactedFromValue(Schema.String.check(Schema.isPattern(/^[^\s\0]{1,1024}$/))),
  }),
]);
export type FeishuBaseConnectionInput = typeof FeishuBaseConnectionInput.Type;

export const FeishuBaseConnectionState = Schema.Struct({
  status: Schema.Literals([
    "missing",
    "disconnected",
    "authorizing",
    "needs_consent",
    "ready",
    "unavailable",
  ]),
  cliVersion: Schema.optionalKey(Schema.NullOr(Schema.String)),
  appName: Schema.optionalKey(Schema.String),
  cliProfile: Schema.optionalKey(Schema.String),
  cliProfiles: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        name: Schema.String,
        appName: Schema.optionalKey(Schema.String),
        authorized: Schema.Boolean,
      }),
    ),
  ),
  source: Schema.optionalKey(Schema.Literals(["cli", "mcp"])),
  authorizationUrl: Schema.NullOr(Schema.String),
  ingress: Schema.Literals(["idle", "managed", "paused"]),
  funnel: Schema.optionalKey(
    Schema.Literals(["missing", "offline", "available", "starting", "failed", "active"]),
  ),
  funnelApprovalUrl: Schema.optionalKey(Schema.String),
  error: Schema.NullOr(Schema.String),
});
export type FeishuBaseConnectionState = typeof FeishuBaseConnectionState.Type;
