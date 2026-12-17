import type { FeishuBaseForm, ScheduledTaskWebhookFilter } from "@t3tools/contracts";

export const FEISHU_BASE_RECORD_FILTERS: ReadonlyArray<ScheduledTaskWebhookFilter> = [
  { path: "body.record_id", op: "startsWith", value: "rec" },
];

export const FEISHU_BASE_RECORD_KEY = "{{body.record_id}}";

// 字段 ID 同时用于请求体和筛选路径，题目显示名可保留原有标点。
export function feishuFormFilterPath(questionId: string) {
  return `body.fields.${questionId}`;
}

// 飞书只需发送记录 ID 和实际参与入口筛选的字段。
export function feishuFormRequestFields(
  form: FeishuBaseForm | undefined,
  filters: ReadonlyArray<{ readonly path: string }>,
) {
  const paths = new Set(filters.map((filter) => filter.path.trim()));
  return form?.questions.filter((question) => paths.has(feishuFormFilterPath(question.id))) ?? [];
}

// 多维表格总表决定查询范围，链接里的子表和视图参数来自浏览器当前打开的页面。
export function feishuBaseUrl(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    !/(^|\.)(feishu\.cn|larksuite\.com)$/.test(url.hostname) ||
    !/^\/(?:base|wiki)\/[A-Za-z0-9]{1,128}\/?$/.test(url.pathname)
  ) {
    return null;
  }
  return `${url.origin}${url.pathname.replace(/\/$/, "")}`;
}
