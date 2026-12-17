import type { FeishuBaseForm } from "@t3tools/contracts";
import { T } from "gt-react";

// 展示授权连接器返回的题目，必填提示遵循表单的可见性规则。
export function FeishuFormQuestions({ form }: { readonly form: FeishuBaseForm }) {
  return (
    <div className="space-y-1.5 rounded-lg border border-border p-3 text-sm">
      <p className="font-medium">
        <T>Form questions</T>
      </p>
      <ul className="max-h-40 space-y-1 overflow-y-auto">
        {form.questions.map((question) => (
          <li key={question.id} className="flex items-baseline justify-between gap-2">
            <span className="min-w-0 break-words">
              {question.title}{" "}
              <code className="text-xs text-muted-foreground">{question.type}</code>
            </span>
            <span className="shrink-0 text-xs text-muted-foreground">
              {question.required ? (
                question.conditional ? (
                  <T>Required when shown</T>
                ) : (
                  <T>Required</T>
                )
              ) : (
                <T>Optional</T>
              )}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
