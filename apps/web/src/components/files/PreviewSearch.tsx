import { PreviewHeaderItem } from "./previewHeaderSlots";
import { Popover, PopoverTrigger, PopoverPopup } from "~/components/ui/popover";
import { observeResize } from "~/lib/observeResize";
import { Button } from "~/components/ui/button";
import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState } from "react";
import { useGT } from "gt-react";
import { SearchIcon, ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { SEARCH_PAGE_SIZE, type PreviewHit, type SearchPage } from "./previewSearchResults";
import { columnName } from "./office/sheet-cells";

const revealSelected = (element: HTMLButtonElement | null) => {
  element?.scrollIntoView({ block: "nearest" });
};

export function PreviewSearch(props: {
  search: (query: string, offset: number, signal: AbortSignal) => Promise<SearchPage>;
  onSelect: (hit: PreviewHit, query: string, action: "navigate" | "confirm") => void;
  onClearHighlight?: () => void;
  revision?: unknown;
  csv?: boolean;
  labelPosition?: (hit: PreviewHit) => PreviewHit;
}) {
  const gt = useGT();
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(false);
  const [query, setQuery] = useState("");
  const listId = useId();
  const [selected, setSelected] = useState(0);
  const offset = selected - (selected % SEARCH_PAGE_SIZE);
  const [page, setPage] = useState<SearchPage | "error" | null>(null);
  const pendingReveal = useRef<number | null>(null);
  const reveal = useEffectEvent(props.onSelect);
  const find = useEffectEvent(props.search);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Cancel superseded worker searches and discard results when the underlying document changes.
  useEffect(() => {
    if (!open || !query) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void find(query, offset, controller.signal).then(
        (result) => {
          if (controller.signal.aborted) return;
          setPage(result);
          setSelected((index) => Math.min(index, Math.max(0, result.total - 1)));
        },
        () => {
          if (!controller.signal.aborted) setPage("error");
        },
      );
    }, 150);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- An edit invalidates results for the same query and page.
  }, [open, query, offset, props.revision]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the followed document position clear of the floating results while navigating.
  useLayoutEffect(() => {
    const header = triggerRef.current?.closest<HTMLElement>("[data-surface-subheader]");
    const popup = popupRef.current;
    if (!open || !following || !header || !popup) return;
    let inset = 0;
    const sync = () => {
      inset = Math.max(inset, popup.offsetHeight + 4);
      header.style.marginBlockEnd = inset + "px";
    };
    sync();
    const stop = observeResize(popup, sync);
    return () => {
      stop();
      header.style.removeProperty("margin-block-end");
    };
  }, [open, following]);
  const change = (value: string) => {
    props.onClearHighlight?.();
    setFollowing(false);
    pendingReveal.current = null;
    setPage(null);
    setSelected(0);
    setQuery(value);
  };
  const move = (value: number) => {
    setFollowing(true);
    pendingReveal.current = value;
    if (value < offset || value >= offset + SEARCH_PAGE_SIZE) setPage(null);
    setSelected(value);
  };
  const select = (hit: PreviewHit) => {
    setOpen(false);
    props.onSelect(hit, query, "confirm");
  };
  const hits = page && page !== "error" ? page.hits : [];
  const activeHit = hits[selected - offset];
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Scroll the document after its viewport is sized and the requested results page has arrived.
  useLayoutEffect(() => {
    if (!open || !following || !activeHit || pendingReveal.current !== selected) return;
    pendingReveal.current = null;
    reveal(activeHit, query, "navigate");
  }, [open, following, activeHit, selected, query]);
  const optionId = (index: number) => `${listId}-${index}`;
  return (
    <PreviewHeaderItem slot="actions">
      <Popover
        open={open}
        onOpenChange={(value) => {
          pendingReveal.current = null;
          setFollowing(false);
          if (value) setPage(null);
          else props.onClearHighlight?.();
          setOpen(value);
        }}
      >
        <PopoverTrigger
          ref={triggerRef}
          aria-label={gt("Find in preview")}
          title={gt("Find in preview")}
          render={<Button variant="ghost" size="icon-sm" />}
        >
          <SearchIcon className="size-3.5" />
        </PopoverTrigger>
        <PopoverPopup
          ref={popupRef}
          keepMounted
          initialFocus={inputRef}
          width="md"
          align="end"
          padding="compact"
          aria-label={gt("Find in preview")}
        >
          <div className="text-xs">
            <label className="flex items-center gap-2 text-muted-foreground">
              <SearchIcon className="size-3.5 shrink-0" aria-hidden />
              <input
                ref={inputRef}
                type="search"
                role="combobox"
                aria-autocomplete="list"
                aria-controls={query ? listId : undefined}
                aria-expanded={open && hits.length > 0}
                aria-activedescendant={open && activeHit ? optionId(selected) : undefined}
                value={query}
                aria-label={gt("Find in preview")}
                placeholder={gt("Find in preview")}
                className="h-7 min-w-0 flex-1 px-2.5 bg-transparent rounded-sm text-foreground no-underline outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring/40"
                onChange={(e) => change(e.target.value)}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                  if (!activeHit || !page || page === "error") return;
                  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                    event.preventDefault();
                    const step = event.key === "ArrowDown" ? 1 : -1;
                    move(Math.max(0, Math.min(selected + step, page.total - 1)));
                  } else if (event.key === "Enter") {
                    event.preventDefault();
                    select(activeHit);
                  }
                }}
              />
            </label>
            {query && (
              <div className="mt-1 border-t border-border/40 pt-1.5">
                <div className="flex items-center gap-2 text-muted-foreground">
                  <span role="status">
                    {page === "error"
                      ? gt("Search failed")
                      : !page
                        ? gt("Searching…")
                        : gt("{count} results", { count: page.total })}
                  </span>
                  {page && page !== "error" && (offset > 0 || page.total > SEARCH_PAGE_SIZE) && (
                    <>
                      <button
                        type="button"
                        aria-label={gt("Previous page")}
                        disabled={!offset}
                        onClick={() => move(Math.max(0, offset - SEARCH_PAGE_SIZE))}
                      >
                        <ChevronLeftIcon className="size-4" />
                      </button>
                      <span>
                        {offset + 1}–{Math.min(page.total, offset + SEARCH_PAGE_SIZE)}
                      </span>
                      <button
                        type="button"
                        aria-label={gt("Next page")}
                        disabled={offset + SEARCH_PAGE_SIZE >= page.total}
                        onClick={() => move(offset + SEARCH_PAGE_SIZE)}
                      >
                        <ChevronRightIcon className="size-4" />
                      </button>
                    </>
                  )}
                </div>
                <ul
                  id={listId}
                  role="listbox"
                  aria-label={gt("Find in preview")}
                  hidden={!hits.length}
                  className="file-preview-scroll max-h-24 overflow-y-auto"
                >
                  {hits.map((hit, index) => {
                    const active = selected === offset + index;
                    const location = props.labelPosition?.(hit) ?? hit;
                    return (
                      <li role="presentation" key={hit.row + "/" + hit.column}>
                        <button
                          type="button"
                          ref={active ? revealSelected : undefined}
                          role="option"
                          tabIndex={-1}
                          aria-selected={active}
                          id={optionId(offset + index)}
                          className="aria-selected:bg-accent flex w-full items-baseline gap-2 rounded px-1 py-0.5 text-start hover:bg-accent focus-visible:bg-accent"
                          onClick={() => select(hit)}
                        >
                          <span className="shrink-0 font-medium tabular-nums">
                            {location.column === undefined
                              ? gt("Line {line}", { line: location.row + 1 })
                              : props.csv && location.row === 0
                                ? gt("Header") + " · " + columnName(location.column)
                                : gt("Row {row}", {
                                    row: props.csv ? location.row : location.row + 1,
                                  }) +
                                  " · " +
                                  columnName(location.column)}
                          </span>
                          <span className="truncate text-muted-foreground">{hit.text}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </div>
        </PopoverPopup>
      </Popover>
    </PreviewHeaderItem>
  );
}
