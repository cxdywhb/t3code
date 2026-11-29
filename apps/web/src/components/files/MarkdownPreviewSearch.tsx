import { useEffect, useRef } from "react";
import { PreviewSearch } from "./PreviewSearch";
import { collectHit, type PreviewHit, type SearchPage } from "./previewSearchResults";

export const FILE_SEARCH = { fileSearch: true };

const highlightName = "t3-preview-find-active";

function markdownSearchPattern(query: string) {
  return new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
}

function clearHighlight(painted: Highlight | null) {
  if (painted && CSS.highlights.get(highlightName) === painted)
    CSS.highlights.delete(highlightName);
}

export function MarkdownPreviewSearch(props: {
  chunks: readonly { text: string; lines?: number }[];
  reveal: (
    hit: PreviewHit,
    query: string,
    highlight: ((range: Range) => void) | undefined,
    isCurrent: () => boolean,
  ) => void;
}) {
  const painted = useRef<Highlight | null>(null);
  const request = useRef(0);
  const reset = () => {
    request.current++;
    clearHighlight(painted.current);
    painted.current = null;
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Release this preview's range from the document highlight registry on unmount.
  useEffect(
    () => () => {
      request.current++;
      clearHighlight(painted.current);
    },
    [],
  );
  const highlight = (range: Range) => {
    if (typeof Highlight === "undefined") return;
    painted.current = new Highlight(range);
    CSS.highlights.set(highlightName, painted.current);
  };
  return (
    <PreviewSearch
      revision={props.chunks}
      onClearHighlight={reset}
      onSelect={(hit, query, action) => {
        reset();
        const id = request.current;
        props.reveal(
          hit,
          query,
          action === "navigate" ? highlight : undefined,
          () => id === request.current,
        );
      }}
      search={async (query, offset, signal) => {
        const result: SearchPage = { total: 0, hits: [] };
        const pattern = markdownSearchPattern(query);
        let row = 0;
        let lastYield = performance.now();
        for (const [chunk, part] of props.chunks.entries()) {
          let localRow = 0;
          for (const line of part.text.matchAll(/([^\r\n]*)(?:\r\n|\r|\n|$)/g)) {
            if (part.lines !== undefined && localRow++ >= part.lines) break;
            if (line.index === part.text.length && part.text.length && !/[\r\n]$/.test(part.text))
              break;
            const value = line[1]!;
            const at = value.search(pattern);
            if (at >= 0) {
              const length = result.hits.length;
              collectHit(result, offset, row, undefined, value, at);
              if (result.hits.length > length)
                Object.assign(result.hits[length]!, { chunk, position: line.index + at });
            }
            row++;
            if ((row & 255) === 0 && performance.now() - lastYield > 12) {
              await new Promise((resolve) => setTimeout(resolve, 0));
              signal.throwIfAborted();
              lastYield = performance.now();
            }
          }
        }
        return result;
      }}
    />
  );
}

export function revealMarkdownMatch(
  root: HTMLElement | null | undefined,
  position: number,
  query: string,
  source: string,
  highlight?: (range: Range) => void,
) {
  if (!root) return;
  let target = root;
  let start = 0;
  for (const node of root.querySelectorAll<HTMLElement>("[data-preview-offset]")) {
    const offset = Number(node.dataset.previewOffset);
    if (offset <= position && position < Number(node.dataset.previewEnd) && offset >= start) {
      target = node;
      start = offset;
    }
  }
  const pattern = markdownSearchPattern(query);
  let skip = [...source.slice(start, position).matchAll(pattern)].length;
  const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    for (const match of (node.textContent ?? "").matchAll(pattern)) {
      if (skip-- <= 0) {
        const range = document.createRange();
        range.setStart(node, match.index);
        range.setEnd(node, match.index + match[0].length);
        if (highlight) {
          highlight(range);
        } else {
          const selection = window.getSelection();
          selection?.removeAllRanges();
          selection?.addRange(range);
        }
        node.parentElement?.scrollIntoView({ block: "nearest" });
        return;
      }
    }
  }
  target.scrollIntoView({ block: "nearest" });
}
