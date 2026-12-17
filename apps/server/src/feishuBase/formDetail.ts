import {
  FeishuBaseForm,
  FeishuBaseFormQuestionId,
  type FeishuBaseFormResult,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

const validForm = Schema.is(FeishuBaseForm);
const formDetail = Schema.Struct({
  exit_code: Schema.Literal(0),
  result: Schema.Struct({
    ok: Schema.Literal(true),
    data: Schema.Struct({
      name: Schema.optionalKey(Schema.NullOr(Schema.String)),
      title: Schema.optionalKey(Schema.NullOr(Schema.String)),
      base_token: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9]{1,128}$/)),
      table_id: Schema.optionalKey(
        Schema.NullOr(Schema.String.check(Schema.isPattern(/^tbl[A-Za-z0-9]{1,125}$/))),
      ),
      questions: Schema.Array(
        Schema.Struct({
          id: FeishuBaseFormQuestionId,
          title: Schema.String,
          type: Schema.Union([Schema.String, Schema.Number]),
          required: Schema.optionalKey(Schema.Boolean),
          filter: Schema.optionalKey(Schema.Unknown),
          visible_rule: Schema.optionalKey(Schema.Unknown),
        }),
      ),
    }),
  }),
});
const decodeFormDetail = Schema.decodeUnknownOption(formDetail);
const decodeFormDetailJson = Schema.decodeUnknownOption(Schema.fromJsonString(formDetail));
const decodeVisibility = Schema.decodeUnknownOption(
  Schema.Struct({ conditions: Schema.Array(Schema.Unknown) }),
);

// 只返回任务设置所需的元数据，避免把 CLI 的原始输出暴露给客户端。
export function readFeishuFormDetail(
  origin: string,
  result: { readonly structuredContent?: unknown; readonly text?: string | undefined },
): FeishuBaseFormResult {
  const decoded = result.structuredContent
    ? decodeFormDetail(result.structuredContent)
    : decodeFormDetailJson(result.text);
  if (decoded._tag === "None") return { status: "unavailable", reason: "read_failed" };
  const { base_token, table_id, name, title, questions } = decoded.value.result.data;
  const formName = name?.trim() || title?.trim();
  const form = {
    ...(formName ? { name: formName } : {}),
    baseUrl: `${origin}/base/${base_token}`,
    tableId: table_id ?? null,
    questions: questions.map((question) => {
      const visibility = decodeVisibility(question.filter ?? question.visible_rule);
      return {
        id: question.id,
        title: question.title,
        type: String(question.type),
        required: question.required ?? false,
        conditional: visibility._tag === "Some" && visibility.value.conditions.length > 0,
      };
    }),
  };
  return validForm(form)
    ? { status: "ready", form }
    : { status: "unavailable", reason: "read_failed" };
}
