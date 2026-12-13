export function readMuseHistory(input: {
  path: string;
  cursor: string;
  localTurns: readonly { after: string; end: string }[];
}) {
  if (location.origin !== "https://muse.ai" || location.pathname !== input.path) return null;
  const rows = Array.from(document.querySelectorAll<HTMLElement>('[data-message-item="true"]'));
  const indexes = new Map(rows.map((row, i) => [row.dataset.messageId, i]));
  let index = indexes.get(input.cursor);
  if (index === undefined) return null;

  const localEnds = new Map(input.localTurns.map((turn) => [turn.after, turn.end]));
  const rounds: { id: string; question: string; answer: string }[] = [];
  let cursor = input.cursor;
  let chars = 0;
  while (index + 1 < rows.length && rounds.length < 8) {
    const localEnd = localEnds.get(cursor);
    if (localEnd) {
      const next = indexes.get(localEnd);
      if (next === undefined || next <= index) break;
      index = next;
      cursor = localEnd;
      continue;
    }

    const question = rows[index + 1]!;
    if (question.dataset.messageRole !== "user" || !question.dataset.messageId) break;
    let end: number = index + 2;
    while (rows[end]?.dataset.messageRole === "assistant") end++;
    if (end === index + 2 || (end < rows.length && rows[end]!.dataset.messageRole !== "user"))
      break;
    const replies = rows.slice(index + 2, end);
    const last = replies.at(-1)!;
    const lastId = last.dataset.messageId;
    if (
      !lastId ||
      !last.querySelector('[aria-busy="false"]') ||
      replies.some(
        (row) =>
          !row.dataset.messageId ||
          row.querySelector('[aria-busy="true"],[data-hatch-markdown-streaming="true"]'),
      )
    )
      break;
    if (
      end === rows.length &&
      document.querySelector('button[aria-label*="停止"],button[aria-label*="Stop"]')
    )
      break;

    const limit = (value: string) =>
      value.length <= 48_000
        ? value
        : value.slice(0, 48_000) + "\n\n（其余内容请查看 Muse 原网页。）";
    const user = limit(
      Array.from(
        question.querySelectorAll<HTMLElement>('[dir="auto"],[data-hatch-user-message-body]'),
      )
        .map((part) => part.innerText)
        .sort((a, b) => b.length - a.length)[0] ?? question.innerText,
    );
    const text = limit(
      replies
        .flatMap((row) => {
          const body = row.querySelector<HTMLElement>('[data-hatch-assistant-message-body="true"]');
          if (!body) return [];
          const blocks = body.querySelectorAll<HTMLElement>(
            '[data-hatch-markdown-streaming="false"]',
          );
          // 恢复页面时，已完成的历史回复可以直接渲染在正文容器内。
          return blocks.length ? Array.from(blocks, (part) => part.innerText) : [body.innerText];
        })
        .filter((part) => part.trim())
        .join("\n\n"),
    );
    const interrupted = replies.some(
      (row) =>
        row.querySelector('[data-stopped="true"],[data-error="true"]') ||
        /^(已停止生成|已停止回答|Stopped generating|Response stopped)$/im.test(row.innerText),
    );
    if (user.trim() && text.trim() && !interrupted) {
      if (rounds.length && chars + user.length + text.length > 100_000) break;
      rounds.push({ id: question.dataset.messageId, question: user, answer: text });
      chars += user.length + text.length;
    } else if (!interrupted && end === rows.length) {
      // 正文容器可能晚于生成状态渲染。
      break;
    }
    index = end - 1;
    cursor = lastId;
  }
  return { cursor, rounds };
}
