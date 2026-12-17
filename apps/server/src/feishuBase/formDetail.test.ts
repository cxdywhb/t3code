import { describe, expect, it } from "vite-plus/test";

import { readFeishuFormDetail } from "./formDetail.ts";

describe("readFeishuFormDetail", () => {
  it("reads the connector's form detail envelope and keeps conditional required questions", () => {
    const structuredContent = {
      exit_code: 0,
      result: {
        ok: true,
        data: {
          name: " Project Alpha incident form ",
          base_token: "basExample",
          table_id: "tblExample",
          questions: [
            { id: "fldProject", title: "Project", type: "text", required: true },
            {
              id: "fldEvidence",
              title: "Evidence",
              type: "text",
              required: true,
              filter: {
                conjunction: "and",
                conditions: [{ field_name: "Project", operator: "is", value: ["Project Alpha"] }],
              },
            },
          ],
        },
      },
    };
    const result = {
      status: "ready",
      form: {
        name: "Project Alpha incident form",
        baseUrl: "https://tenant.feishu.cn/base/basExample",
        tableId: "tblExample",
        questions: [
          { id: "fldProject", title: "Project", type: "text", required: true, conditional: false },
          { id: "fldEvidence", title: "Evidence", type: "text", required: true, conditional: true },
        ],
      },
    };
    expect(readFeishuFormDetail("https://tenant.feishu.cn", { structuredContent })).toEqual(result);
    expect(
      readFeishuFormDetail("https://tenant.feishu.cn", { text: JSON.stringify(structuredContent) }),
    ).toEqual(result);
    structuredContent.result.data.questions[0]!.title = "x".repeat(513);
    expect(readFeishuFormDetail("https://tenant.feishu.cn", { structuredContent }).status).toBe(
      "unavailable",
    );
  });
});
