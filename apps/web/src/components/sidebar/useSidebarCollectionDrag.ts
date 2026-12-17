import {
  moveProjectCollectionState,
  moveProjectInCollectionState,
} from "@t3tools/client-runtime/state/project-collections";
import { useRef, useState, type DragEvent } from "react";

import { isElementOfAnyWindow } from "~/lib/ownerWindow";
import { mutateProjectCollections } from "../../state/projectCollectionsSync";
import { sidebarCollectionRowId } from "./SidebarProjectCollectionHeader";
import { sidebarFolderRowId } from "./SidebarProjectFolderHeader";

const DRAG_TYPE = "application/x-t3-project-collection";

type Source = { collectionId: string; projectKey: string | undefined; header: HTMLElement };
type Insertion = { rowId: string; targetId: string; edge: "before" | "after" };

function insertionAt(event: DragEvent<HTMLUListElement>, source: Source): Insertion | null {
  if (!isElementOfAnyWindow(event.target)) return null;
  const list = event.currentTarget;
  let row: Element | null = event.target.closest("li");
  if (event.target === list) {
    // Margins and flex gaps belong to the list, not to either adjacent row.
    const y = event.clientY - list.getBoundingClientRect().top;
    row =
      Array.from(list.querySelectorAll<HTMLElement>(":scope > li:not([aria-hidden])")).find(
        (child) => child.offsetTop >= y,
      ) ?? null;
  }
  // Expanded threads and "Show more" are siblings of their folder in the flat sidebar tree.
  while (row?.parentElement === list) {
    const header = row.querySelector<HTMLElement>("[data-sidebar-row]");
    if (!header) break;
    const { sortCollection, projectFolder, sidebarParent } = header.dataset;
    if (sortCollection) {
      const project = source.projectKey !== undefined;
      if (project && source.collectionId !== sortCollection) return null;
      const targetId = project ? projectFolder : sortCollection;
      if (!targetId || targetId === (source.projectKey ?? source.collectionId)) return null;
      const rect = header.getBoundingClientRect();
      const offset = event.clientY - rect.top - rect.height / 2;
      // A drop at the center should swap adjacent headings in either direction.
      const before =
        (project || !projectFolder) &&
        (Math.abs(offset) <= 1 ? rect.top < source.header.getBoundingClientRect().top : offset < 0);
      return {
        rowId: project ? sidebarFolderRowId(targetId) : sidebarCollectionRowId(targetId),
        targetId,
        edge: before ? "before" : "after",
      };
    }
    if (!sidebarParent) break;
    row = row.previousElementSibling;
  }
  return null;
}

export function useSidebarCollectionDrag(onReorder: () => void) {
  const source = useRef<Source | null>(null);
  const [insertion, setInsertion] = useState<Insertion | null>(null);
  const clear = () => {
    source.current = null;
    setInsertion(null);
  };

  return {
    insertion,
    handlers: {
      onDragStart(event: DragEvent<HTMLUListElement>) {
        if (!isElementOfAnyWindow(event.target)) return;
        const header = event.target.closest<HTMLElement>("[data-sort-collection]");
        const collectionId = header?.dataset.sortCollection;
        if (!header?.draggable || !collectionId) return;
        source.current = { collectionId, projectKey: header.dataset.projectFolder, header };
        event.dataTransfer.setData(DRAG_TYPE, "");
        event.dataTransfer.effectAllowed = "move";
      },
      onDragOver(event: DragEvent<HTMLUListElement>) {
        if (!source.current || !event.dataTransfer.types.includes(DRAG_TYPE)) return;
        const next = insertionAt(event, source.current);
        if (next) {
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
        }
        if (next?.rowId !== insertion?.rowId || next?.edge !== insertion?.edge) setInsertion(next);
      },
      onDragLeave(event: DragEvent<HTMLUListElement>) {
        if (
          source.current &&
          (!isElementOfAnyWindow(event.relatedTarget) ||
            !event.currentTarget.contains(event.relatedTarget))
        ) {
          setInsertion(null);
        }
      },
      onDragEnd: clear,
      onDrop(event: DragEvent<HTMLUListElement>) {
        if (!source.current || !event.dataTransfer.types.includes(DRAG_TYPE)) return;
        const target = insertionAt(event, source.current);
        const { collectionId, projectKey } = source.current;
        clear();
        if (!target) return;
        event.preventDefault();
        onReorder();
        void mutateProjectCollections((current, now) =>
          projectKey === undefined
            ? moveProjectCollectionState(current, collectionId, target, now)
            : moveProjectInCollectionState(current, collectionId, projectKey, target, now),
        );
      },
    },
  };
}
