export function musePage(input: {
  path: string;
  action: "inspect" | "fill" | "readyToSend" | "send" | "read";
  documentId?: number;
  anchor?: string;
  shared?: boolean;
  text?: string;
  offset?: number;
  newThread?: boolean;
}) {
  const path = location.pathname;
  const fail = (error: string) => ({ kind: "error" as const, error });
  if (
    location.origin !== "https://muse.ai" ||
    (path !== input.path && !(input.newThread && /^\/thread\/[\w-]+$/.test(path))) ||
    (input.documentId !== undefined && input.documentId !== performance.timeOrigin)
  ) {
    return fail("页面或登录状态已变化，请在右侧完成登录并核对账号。");
  }
  const wait = (reason: string, generating = false) => ({
    kind: "wait" as const,
    reason,
    generating,
  });
  const editor = document.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="消息"], textarea[aria-label="Message"], textarea[placeholder="消息"], textarea[placeholder="Message"]',
  );
  const messages = Array.from(document.querySelectorAll<HTMLElement>('[data-message-item="true"]'));
  const last = messages.at(-1);
  const id = (el?: HTMLElement) => el?.dataset.messageId;
  const role = (el?: HTMLElement) => el?.dataset.messageRole;
  const streaming = (item: HTMLElement) =>
    item.querySelector('[aria-busy="true"],[data-hatch-markdown-streaming="true"]');
  const interrupted = (item: HTMLElement) =>
    item.querySelector('[data-stopped="true"],[data-error="true"]') ||
    /^(已停止生成|已停止回答|Stopped generating|Response stopped)$/im.test(item.innerText);
  const composer =
    document.querySelector("[data-hatch-composer-chrome]") ??
    editor?.closest("form") ??
    editor?.parentElement?.parentElement ??
    null;
  const stop =
    composer?.querySelector('button[aria-label*="停止"],button[aria-label*="Stop"]') ??
    document.querySelector('button[aria-label*="停止"],button[aria-label*="Stop"]');
  if (document.querySelector('input[type=password],input[autocomplete="one-time-code"]'))
    return fail("请先在原网页完成登录或验证。");

  if (input.action !== "read") {
    if (!editor) return wait("未找到输入框");
    if (editor.disabled) return wait("输入框暂不可用");
    if (!composer) return wait("未找到输入区域");
    const rect = editor.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return wait("等待输入框渲染完成");
    if (input.action === "inspect" && editor.value)
      return fail("输入框已有草稿，未覆盖。请在原网页处理。");
    if (stop || (last && streaming(last)))
      return input.action === "inspect"
        ? wait("等待旁聊生成结束", true)
        : fail("旁聊已开始另一轮生成，未发送。");
    if (input.path === "/thread/new" && messages.length) return fail("新旁聊并非空白，已暂停。");
    if (input.action === "inspect") {
      if (input.shared) {
        // 共用主会话模式：不要求旧锚点仍在 DOM，只要历史已加载且无生成中回复即可接续末尾。
        if (input.path !== "/thread/new") {
          if (!last) return wait("等待已绑定的历史消息加载");
          if (
            !id(last) ||
            role(last) === "user" ||
            (role(last) === "assistant" && !last.querySelector('[aria-busy="false"]'))
          )
            return wait("等待旁聊生成结束", true);
        }
        return { kind: "ready" as const, documentId: performance.timeOrigin, anchor: id(last) };
      }
      // 只在写入前接续网页端已经完成的轮次。填入、点击和回读必须使用同一个新锚点。
      if (input.anchor && id(last) !== input.anchor) {
        const previous = messages.findIndex((item) => id(item) === input.anchor);
        if (previous < 0) return wait("等待已绑定的历史消息加载");
        const extra = messages.slice(previous + 1);
        if (extra.some(interrupted)) return fail("网页上的回答已中断，请核对原旁聊。");
        if (
          !last ||
          role(last) !== "assistant" ||
          !last.querySelector('[aria-busy="false"]') ||
          extra.some(
            (item) =>
              !id(item) || streaming(item) || !["user", "assistant"].includes(role(item) ?? ""),
          )
        )
          return wait("等待旁聊生成结束", true);
      }
      return { kind: "ready" as const, documentId: performance.timeOrigin, anchor: id(last) };
    }
    if (input.anchor && id(last) !== input.anchor)
      return fail("旁聊末尾发生变化，请在原网页核对。");
    if (!input.text || !editor.isConnected || editor.readOnly) return fail("没有可输入的消息框。");
    if (input.action === "fill") {
      if (editor.value) return fail("发现用户草稿，未覆盖。");
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      if (!setter) return fail("无法写入消息框。");
      const tracker = (editor as unknown as { _valueTracker?: { setValue?: (v: string) => void } })
        ._valueTracker;
      tracker?.setValue?.("");
      editor.focus();
      setter.call(editor, input.text);
      editor.dispatchEvent(new Event("input", { bubbles: true }));
      editor.dispatchEvent(new Event("change", { bubbles: true }));
      return { kind: "filled" as const };
    }
    if (editor.value !== input.text) return fail("草稿已改变，已停止发送。");
    const button =
      composer.querySelector<HTMLButtonElement>(
        'button[aria-label="发送"],button[aria-label="Send"],button[type="submit"]',
      ) ??
      document.querySelector<HTMLButtonElement>(
        'button[aria-label="发送"],button[aria-label="Send"]',
      );
    if (!button || button.disabled || button.getAttribute("aria-disabled") === "true") {
      const tracker = (editor as unknown as { _valueTracker?: { setValue?: (v: string) => void } })
        ._valueTracker;
      tracker?.setValue?.("");
      editor.focus();
      editor.dispatchEvent(new Event("input", { bubbles: true }));
      editor.dispatchEvent(new Event("change", { bubbles: true }));
      return wait("发送按钮未就绪");
    }
    if (input.action === "readyToSend") return { kind: "readyToSend" as const };
    button.click();
    return { kind: "sent" as const };
  }

  const anchorIndex = input.anchor ? messages.findIndex((e) => id(e) === input.anchor) : -1;
  if (input.anchor && anchorIndex === -1) return fail("消息锚点已离开当前页面，请核对原旁聊。");
  const added = messages.slice(anchorIndex + 1);
  if (added.filter((item) => role(item) === "user" && id(item)).length > 1)
    return fail("检测到其他消息插入，回复待核对。");
  // 生成期间列表里会有临时节点，也可能拆成多段助手消息（如工具调用前后），等整轮完成后再核对顺序。
  const assistants = added.filter((item) => role(item) === "assistant");
  const lastAssistant = assistants.at(-1);
  if (!lastAssistant || !id(lastAssistant) || path === "/thread/new")
    return wait("等待助手回复出现");
  if (stop || !lastAssistant.querySelector('[aria-busy="false"]') || added.some(streaming))
    return wait("等待助手生成结束");
  if (assistants.some(interrupted)) return fail("回答已中断，请在原网页核对。");
  const bodies = assistants
    .map((item) => item.querySelector<HTMLElement>('[data-hatch-assistant-message-body="true"]'))
    .filter((el): el is HTMLElement => el !== null);
  const blocks = bodies.flatMap((body) =>
    Array.from(body.querySelectorAll<HTMLElement>("[data-hatch-markdown-streaming]")),
  );
  if (
    !blocks.length ||
    blocks.some((block) => block.getAttribute("data-hatch-markdown-streaming") !== "false")
  )
    return wait("等待助手正文渲染完成");
  const user = added[0];
  const lastAdded = added.at(-1);
  if (
    !user ||
    !id(user) ||
    role(user) !== "user" ||
    !lastAdded ||
    !id(lastAdded) ||
    role(lastAdded) === "user" ||
    added.slice(1).some((item) => role(item) === "user")
  )
    return fail("检测到其他消息插入，回复待核对。");
  const text = blocks
    .map((b) => b.innerText)
    .filter((part) => part.trim())
    .join("\n\n");
  if (!text.trim()) return wait("等待助手正文内容");
  const offset = input.offset ?? 0;
  const userText =
    Array.from(user.querySelectorAll<HTMLElement>('[dir="auto"], [data-hatch-user-message-body]'))
      .map((e) => e.innerText)
      .sort((a, b) => b.length - a.length)[0] ?? user.innerText;
  return {
    kind: "reply" as const,
    path,
    userId: id(user)!,
    assistantId: id(lastAdded)!,
    userText: userText.slice(offset, offset + 4000),
    userLength: userText.length,
    piece: text.slice(offset, offset + 4000),
    length: text.length,
    rich: bodies.some(
      (body) =>
        !!body.querySelector(
          'a, img, video, audio, iframe, pre, table, button, [role="button"], [data-testid*="widget"]',
        ),
    ),
  };
}

export type PageAction = Parameters<typeof musePage>[0];
export type PageResult = ReturnType<typeof musePage>;
