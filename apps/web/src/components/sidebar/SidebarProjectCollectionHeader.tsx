import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ContextMenuSource, SidebarProjectCollection } from "@t3tools/contracts";
import { ChevronDownIcon, FolderIcon, FolderOpenIcon, MoreHorizontalIcon } from "lucide-react";
import { msg, T, useGT, useMessages } from "gt-react";
import { memo } from "react";

import { cn } from "~/lib/utils";
import { contextMenuSourceOf } from "../../contextMenuSource";
import { projectIconColorClassName } from "../../projectIconColors";
import { useUiStateStore } from "../../uiStateStore";
import { resolveSidebarFolderDot, resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const COLLECTION_DOT_CLASS_NAME = {
  attention: "bg-warning",
  failed: "bg-error",
  unread: "bg-success",
  working: "bg-info",
} as const;

const COLLECTION_DOT_LABEL = {
  attention: msg({ context: "project collection status, read after its name" })`, needs you`,
  failed: msg({ context: "project collection status, read after its name" })`, failed`,
  unread: msg({ context: "project collection status, read after its name" })`, done`,
  working: msg({ context: "project collection status, read after its name" })`, working`,
} as const;

export function sidebarCollectionRowId(collectionId: string) {
  return `collection:${collectionId}`;
}

export const SidebarProjectCollectionHeader = memo(function SidebarProjectCollectionHeader(props: {
  collection: SidebarProjectCollection;
  collapsed: boolean;
  projectCount: number;
  hiddenThreads: readonly EnvironmentThreadShell[];
  onToggle: (collection: SidebarProjectCollection) => void;
  onEdit: (collection: SidebarProjectCollection) => void;
  onContextMenu: (
    collection: SidebarProjectCollection,
    position: { x: number; y: number },
    source: ContextMenuSource,
  ) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { collection, collapsed, projectCount, hiddenThreads } = props;
  const rowId = sidebarCollectionRowId(collection.id);
  const localLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const hasHiddenThreads = collapsed && hiddenThreads.length > 0;
  const dot = hasHiddenThreads
    ? resolveSidebarFolderDot(
        hiddenThreads.map((thread) => ({
          ...thread,
          lastVisitedAt: resolveThreadLastVisitedAt(
            thread.lastVisitedAt,
            localLastVisitedAtById[
              scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))
            ],
          ),
        })),
      )
    : null;
  const trailingCount = collapsed ? hiddenThreads.length : projectCount;
  const hasCount = trailingCount > 0;
  const iconColorClass = collection.color
    ? projectIconColorClassName(collection.color)
    : "text-sidebar-foreground/70";

  return (
    <li
      data-testid="sidebar-project-collection"
      data-collection-id={collection.id}
      className="group/project-collection relative mt-2.5 list-none first:mt-0"
    >
      <button
        type="button"
        data-sidebar-row={rowId}
        aria-expanded={!collapsed}
        onClick={() => props.onToggle(collection)}
        onContextMenu={(event) => {
          event.preventDefault();
          props.onContextMenu(
            collection,
            { x: event.clientX, y: event.clientY },
            contextMenuSourceOf(event),
          );
        }}
        className="flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-(--control-radius) px-(--sidebar-row-content-inset) text-left outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        {collapsed ? (
          <FolderIcon aria-hidden className={cn("size-4 shrink-0", iconColorClass)} />
        ) : (
          <FolderOpenIcon aria-hidden className={cn("size-4 shrink-0", iconColorClass)} />
        )}
        <span className="min-w-0 flex-1 truncate text-sm font-semibold text-sidebar-foreground">
          {collection.name}
        </span>
        {dot ? (
          <span className={cn("size-1.5 shrink-0 rounded-full", COLLECTION_DOT_CLASS_NAME[dot])}>
            <span className="sr-only">{m(COLLECTION_DOT_LABEL[dot])}</span>
          </span>
        ) : null}
        <span
          className={cn(
            "flex min-w-0 shrink-0 justify-end group-hover/project-collection:min-w-4 group-has-[[data-sidebar-action-for]:focus]/project-collection:min-w-4 pointer-coarse:min-w-4",
            !hasCount &&
              "-ml-2.5 group-hover/project-collection:ml-0 group-has-[[data-sidebar-action-for]:focus]/project-collection:ml-0 pointer-coarse:ml-0",
          )}
        >
          {hasCount ? (
            <span className="text-xs tabular-nums text-sidebar-muted-foreground group-hover/project-collection:invisible group-has-[[data-sidebar-action-for]:focus]/project-collection:invisible pointer-coarse:invisible">
              {trailingCount}
            </span>
          ) : null}
        </span>
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "size-3 shrink-0 text-sidebar-muted-foreground transition-transform",
            collapsed && "-rotate-90",
          )}
        />
      </button>
      <span className="absolute top-0 right-6 flex h-8 items-center opacity-0 focus-within:opacity-100 group-hover/project-collection:opacity-100 pointer-coarse:opacity-100">
        <SharedTooltipTrigger
          render={
            <Button
              data-sidebar-action-for={rowId}
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Collection options for ${{ collection: collection.name }}`}
              onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                props.onContextMenu(
                  collection,
                  { x: rect.left, y: rect.bottom + 4 },
                  event.detail === 0 ? "keyboard" : "mouse",
                );
              }}
            />
          }
          label={gt`Collection options`}
        >
          <MoreHorizontalIcon aria-hidden />
        </SharedTooltipTrigger>
      </span>
      {!collapsed && projectCount === 0 ? (
        <div className="relative flex items-center justify-between gap-2 py-1 ps-7 pe-(--sidebar-row-content-inset)">
          <span
            aria-hidden
            className="pointer-events-none absolute inset-y-0 start-4.5 w-px bg-sidebar-border/65"
          />
          <span className="truncate text-xs text-sidebar-muted-foreground">
            <T>No projects in collection</T>
          </span>
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            onClick={() => props.onEdit(collection)}
          >
            <T>Add</T>
          </Button>
        </div>
      ) : null}
    </li>
  );
});
