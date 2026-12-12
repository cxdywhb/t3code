import { CheckIcon } from "lucide-react";
import type { ReactNode } from "react";
import {
  VirtualizedComboboxList,
  type VirtualizedComboboxController,
} from "../VirtualizedComboboxList";

export function ProjectScopeRowIcon(props: { isSelected: boolean; children: ReactNode }) {
  return (
    <span className="relative flex shrink-0">
      {props.children}
      {props.isSelected ? (
        <span className="pointer-events-none absolute -right-1 -bottom-1 grid size-3 place-items-center rounded-full bg-primary ring-2 ring-popover">
          <CheckIcon className="size-2 text-primary-foreground" strokeWidth={4} aria-hidden />
        </span>
      ) : null}
    </span>
  );
}

export function SidebarProjectScopeList<Item extends { readonly value: string }>(props: {
  readonly items: readonly Item[];
  readonly controller: VirtualizedComboboxController;
  readonly selectedKey: string | undefined;
  readonly query: string;
  readonly renderItem: (item: Item, index: number) => ReactNode;
}) {
  const keys = props.items.map((item) => item.value);
  return (
    <VirtualizedComboboxList
      items={keys}
      controller={props.controller}
      initialSelectedIndex={props.selectedKey === undefined ? -1 : keys.indexOf(props.selectedKey)}
      searchQuery={props.query}
      aria-multiselectable
      renderItem={(_key, index) => props.renderItem(props.items[index]!, index)}
    />
  );
}
