import {
  DndContext,
  type DragEndEvent,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { restrictToParentElement, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  createProjectCollectionState,
  deleteProjectCollectionState,
  findCollectionForProject,
  moveProjectCollectionState,
  normalizeProjectCollections,
  removeCollectionScopeKeys,
  updateProjectCollectionState,
} from "@t3tools/client-runtime/state/project-collections";
import {
  groupIconFallbacks,
  pickableProjectGroups,
} from "@t3tools/client-runtime/state/project-grouping";
import {
  MAX_SIDEBAR_PROJECT_COLLECTION_NAME_LENGTH,
  MAX_SIDEBAR_PROJECT_COLLECTIONS,
  type ProjectIconColor,
  type ProjectIconOverride,
  type SidebarProjectCollection,
} from "@t3tools/contracts";
import { part, plural, T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  FolderPlusIcon,
  GripVerticalIcon,
  ListFilterIcon,
  PencilIcon,
  PlusIcon,
  RotateCcwIcon,
  Trash2Icon,
} from "lucide-react";
import { lazy, Suspense, useId, useState } from "react";

import { cn, randomUUID } from "~/lib/utils";
import { persistClientSettingsPatch, useClientSettings } from "../../hooks/useSettings";
import {
  mutateProjectCollections,
  useConnectedCollectionSyncCount,
} from "../../state/projectCollectionsSync";
import { useSidebarProjectGroups } from "../../hooks/useSidebarProjectGroups";
import { PROJECT_ICON_COLORS } from "../../projectIconColors";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { useUiStateStore } from "../../uiStateStore";
import { ProjectFavicon } from "../ProjectFavicon";
import { Button } from "../ui/button";
import { CheckboxMark } from "../ui/checkbox";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { ScrollArea } from "../ui/scroll-area";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Switch } from "../ui/switch";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { toastManager } from "../ui/toast";
import { ProjectCollectionIcon } from "./ProjectCollectionIcon";

const ProjectIconPickerDialog = lazy(() =>
  import("../settings/ProjectIconPickerDialog").then((module) => ({
    default: module.ProjectIconPickerDialog,
  })),
);

export function deleteProjectCollectionAndClearScope(collectionId: string) {
  const uiState = useUiStateStore.getState();
  const nextScopeKeys = removeCollectionScopeKeys(uiState.sidebarProjectScopeKeys, collectionId);
  if (nextScopeKeys.length !== uiState.sidebarProjectScopeKeys.length) {
    uiState.setSidebarProjectScopeKeys(nextScopeKeys);
  }
  return mutateProjectCollections((current, now) =>
    deleteProjectCollectionState(current, collectionId, now),
  );
}

function SortableSelectedProjectRow({
  group,
  canReorder,
  isFirst,
  isLast,
  onToggle,
  onMoveUp,
  onMoveDown,
}: {
  readonly group: SidebarProjectSnapshot;
  readonly canReorder: boolean;
  readonly isFirst: boolean;
  readonly isLast: boolean;
  readonly onToggle: () => void;
  readonly onMoveUp: () => void;
  readonly onMoveDown: () => void;
}) {
  const gt = useGT();
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: group.projectKey, disabled: !canReorder });

  return (
    <div
      ref={setNodeRef}
      data-testid="collection-selected-project-row"
      data-project-key={group.projectKey}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        "flex items-center gap-1 rounded-md bg-accent/40 pr-1 outline-none transition-colors hover:bg-accent/60",
        isDragging && "relative z-10 bg-background shadow-md ring-1 ring-border",
      )}
    >
      <button
        type="button"
        role="checkbox"
        aria-checked={true}
        onClick={onToggle}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-md py-1.5 pl-2 pr-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <CheckboxMark checked={true} />
        <ProjectFavicon
          project={group}
          fallbackProjects={groupIconFallbacks(group.memberProjects, group)}
          className="size-4 shrink-0"
        />
        <span className="min-w-0 flex-1 truncate text-sm text-foreground">{group.displayName}</span>
      </button>
      {canReorder ? (
        <span className="flex shrink-0 items-center gap-0.5">
          <span
            ref={setActivatorNodeRef}
            {...attributes}
            {...listeners}
            aria-label={gt`Drag to reorder ${{ project: group.displayName }}`}
            className="flex size-6 cursor-grab touch-none items-center justify-center rounded text-muted-foreground/70 outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring active:cursor-grabbing"
          >
            <GripVerticalIcon aria-hidden className="size-3.5" />
          </span>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost-muted"
            disabled={isFirst}
            aria-label={gt`Move ${{ project: group.displayName }} up`}
            onClick={onMoveUp}
          >
            <ArrowUpIcon aria-hidden />
          </Button>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost-muted"
            disabled={isLast}
            aria-label={gt`Move ${{ project: group.displayName }} down`}
            onClick={onMoveDown}
          >
            <ArrowDownIcon aria-hidden />
          </Button>
        </span>
      ) : null}
    </div>
  );
}

function ProjectCollectionForm({
  mode,
  collection,
  initialProjectKeys,
  onClose,
  onSaved,
  onDeleted,
}: {
  readonly mode: "create" | "edit";
  readonly collection: SidebarProjectCollection | null;
  readonly initialProjectKeys: readonly string[];
  readonly onClose: () => void;
  readonly onSaved?: ((saved: SidebarProjectCollection) => void) | undefined;
  readonly onDeleted?: ((collectionId: string) => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const nameId = useId();
  const boringSidebarEnabled = useClientSettings((settings) => settings.boringSidebarEnabled);
  const rawCollections = useClientSettings((settings) => settings.sidebarProjectCollections);
  const collections = normalizeProjectCollections(rawCollections);
  const allGroups = useSidebarProjectGroups();
  const pickableProjects = pickableProjectGroups(allGroups).filter((group) => !group.isScratch);
  const pickableByKey = new Map(
    pickableProjects.map((group) => [group.projectKey, group] as const),
  );
  const pickableKeySet = new Set(pickableByKey.keys());

  const [name, setName] = useState(collection?.name ?? "");
  const [icon, setIcon] = useState<ProjectIconOverride | null>(collection?.icon ?? null);
  const [legacyColor, setLegacyColor] = useState<ProjectIconColor | null>(
    collection?.icon ? null : (collection?.color ?? null),
  );
  const [iconPickerOpen, setIconPickerOpen] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<readonly string[]>(() =>
    collection ? [...collection.projectKeys] : [...new Set(initialProjectKeys)],
  );
  const [query, setQuery] = useState("");
  const [showUnassignedOnly, setShowUnassignedOnly] = useState(false);
  const [unassignedSnapshotKeys, setUnassignedSnapshotKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [saving, setSaving] = useState(false);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const selectedKeySet = new Set(selectedKeys);
  const visibleSelectedKeys = selectedKeys.filter((key) => pickableKeySet.has(key));
  const hiddenPreservedKeys = selectedKeys.filter((key) => !pickableKeySet.has(key));
  const visibleSelectedGroups = visibleSelectedKeys.map((key) => pickableByKey.get(key)!);
  const unselectedProjects = pickableProjects.filter(
    (group) => !selectedKeySet.has(group.projectKey),
  );
  const visibleSelectedCount = visibleSelectedKeys.length;

  const isCurrentlyUnassigned = (projectKey: string) => {
    if (selectedKeySet.has(projectKey)) return false;
    const owner = findCollectionForProject(collections, projectKey);
    return owner === null || owner.id === collection?.id;
  };
  const unassignedCount = pickableProjects.filter((group) =>
    isCurrentlyUnassigned(group.projectKey),
  ).length;

  const handleToggleUnassignedOnly = () => {
    setShowUnassignedOnly((current) => {
      const next = !current;
      if (next) {
        setUnassignedSnapshotKeys(
          new Set(
            pickableProjects
              .filter((group) => isCurrentlyUnassigned(group.projectKey))
              .map((group) => group.projectKey),
          ),
        );
      } else {
        setUnassignedSnapshotKeys(new Set());
      }
      return next;
    });
  };

  const normalizedQuery = query.trim().toLowerCase();
  const isFiltering = showUnassignedOnly || normalizedQuery.length > 0;
  const filteredProjects = pickableProjects.filter((group) => {
    if (
      showUnassignedOnly &&
      !isCurrentlyUnassigned(group.projectKey) &&
      !unassignedSnapshotKeys.has(group.projectKey)
    ) {
      return false;
    }
    if (normalizedQuery.length > 0 && !group.displayName.toLowerCase().includes(normalizedQuery)) {
      return false;
    }
    return true;
  });

  const trimmedName = name.trim();
  const canSave = !saving && trimmedName.length > 0;
  const hasCustomIcon = icon !== null || legacyColor !== null;
  const colorLabel = (value: ProjectIconColor) => {
    const matched = PROJECT_ICON_COLORS.find((option) => option.value === value);
    return matched ? m(matched.label) : value;
  };
  const iconSummary =
    icon?.kind === "lucide"
      ? `${icon.name} · ${colorLabel(icon.color)}`
      : icon?.kind === "monogram"
        ? `${icon.text} · ${colorLabel(icon.color)}`
        : icon?.kind === "emoji"
          ? `${icon.emoji} ${gt`Emoji`}`
          : legacyColor !== null
            ? colorLabel(legacyColor)
            : gt`Default folder`;

  const toggleProjectKey = (projectKey: string) => {
    setSelectedKeys((current) => {
      if (current.includes(projectKey)) {
        return current.filter((key) => key !== projectKey);
      }
      const visible = current.filter((key) => pickableKeySet.has(key));
      const hidden = current.filter((key) => !pickableKeySet.has(key));
      return [...visible, projectKey, ...hidden];
    });
  };

  const moveSelectedProject = (projectKey: string, direction: "up" | "down") => {
    setSelectedKeys((current) => {
      const visible = current.filter((key) => pickableKeySet.has(key));
      const hidden = current.filter((key) => !pickableKeySet.has(key));
      const index = visible.indexOf(projectKey);
      if (index === -1) return current;
      const targetIndex = direction === "up" ? index - 1 : index + 1;
      if (targetIndex < 0 || targetIndex >= visible.length) return current;
      return [...arrayMove(visible, index, targetIndex), ...hidden];
    });
  };

  const handleSelectedDragEnd = (event: DragEndEvent) => {
    if (event.over === null || event.active.id === event.over.id) return;
    const activeKey = String(event.active.id);
    const overKey = String(event.over.id);
    setSelectedKeys((current) => {
      const visible = current.filter((key) => pickableKeySet.has(key));
      const hidden = current.filter((key) => !pickableKeySet.has(key));
      const oldIndex = visible.indexOf(activeKey);
      const newIndex = visible.indexOf(overKey);
      if (oldIndex === -1 || newIndex === -1) return current;
      return [...arrayMove(visible, oldIndex, newIndex), ...hidden];
    });
  };

  const handleSubmit = async () => {
    if (!canSave) return;
    setSaving(true);
    const orderedKeys = [...visibleSelectedKeys, ...hiddenPreservedKeys];
    if (mode === "create") {
      if (collections.length >= MAX_SIDEBAR_PROJECT_COLLECTIONS) {
        setSaving(false);
        toastManager.add({
          type: "warning",
          title: gt`Maximum number of project collections reached`,
        });
        return;
      }
      const nextId = randomUUID();
      const saved = await mutateProjectCollections((current, now) =>
        createProjectCollectionState(
          current,
          {
            id: nextId,
            name: trimmedName,
            color: icon ? null : legacyColor,
            icon,
            projectKeys: orderedKeys,
          },
          now,
        ),
      );
      setSaving(false);
      const created = saved.sidebarProjectCollections.find((entry) => entry.id === nextId);
      if (created) onSaved?.(created);
      onClose();
      return;
    }

    if (!collection) {
      setSaving(false);
      onClose();
      return;
    }
    const saved = await mutateProjectCollections((current, now) =>
      updateProjectCollectionState(
        current,
        collection.id,
        {
          name: trimmedName,
          color: icon ? null : legacyColor,
          icon,
          projectKeys: orderedKeys,
        },
        now,
      ),
    );
    setSaving(false);
    const updated = saved.sidebarProjectCollections.find((entry) => entry.id === collection.id);
    if (updated) onSaved?.(updated);
    onClose();
  };

  const handleDelete = async () => {
    if (!collection || saving) return;
    setSaving(true);
    await deleteProjectCollectionAndClearScope(collection.id);
    setSaving(false);
    onDeleted?.(collection.id);
    onClose();
  };

  return (
    <>
      <form
        className="flex min-h-0 flex-col"
        onSubmit={(event) => {
          event.preventDefault();
          void handleSubmit();
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {mode === "create" ? <T>New project collection</T> : <T>Edit project collection</T>}
          </DialogTitle>
          <DialogDescription>
            <T>Group related projects together without moving folders or threads.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex min-h-0 flex-col">
          <div className="flex min-h-0 flex-col gap-4">
            <div className="grid gap-1.5">
              <Label htmlFor={nameId}>
                <T>Name</T>
              </Label>
              <div className="flex items-center gap-2">
                <SharedTooltipTrigger
                  render={
                    <button
                      type="button"
                      disabled={saving}
                      aria-label={gt`Choose collection icon`}
                      onClick={() => setIconPickerOpen(true)}
                      className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md border border-border bg-muted/40 outline-none transition-colors hover:border-foreground/30 hover:bg-accent/70 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
                    />
                  }
                  label={<T>Choose icon</T>}
                >
                  <ProjectCollectionIcon icon={icon} color={legacyColor} className="size-4" />
                </SharedTooltipTrigger>
                <div className="min-w-0 flex-1">
                  <Input
                    id={nameId}
                    value={name}
                    maxLength={MAX_SIDEBAR_PROJECT_COLLECTION_NAME_LENGTH}
                    placeholder={gt`e.g. Frontend, Mobile, Work`}
                    onChange={(event) => setName(event.target.value)}
                    disabled={saving}
                    required
                    autoFocus
                  />
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between gap-3 rounded-lg border border-border/60 bg-muted/20 px-3 py-2">
              <div className="min-w-0">
                <div className="text-xs font-medium text-foreground">
                  <T>Collection icon</T>
                </div>
                <div className="truncate text-xs text-muted-foreground">{iconSummary}</div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {hasCustomIcon ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost-muted"
                    disabled={saving}
                    onClick={() => {
                      setIcon(null);
                      setLegacyColor(null);
                    }}
                  >
                    <RotateCcwIcon aria-hidden />
                    <T>Reset</T>
                  </Button>
                ) : null}
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={saving}
                  onClick={() => setIconPickerOpen(true)}
                >
                  <T>Choose icon</T>
                </Button>
              </div>
            </div>

            <div className="flex min-h-0 flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-muted-foreground">
                  <T>Projects</T>
                </span>
                <span className="text-xs tabular-nums text-muted-foreground">
                  {gt`${plural(
                    { count: visibleSelectedCount },
                    {
                      one: part`${{ count: visibleSelectedCount }} selected`,
                      other: part`${{ count: visibleSelectedCount }} selected`,
                    },
                  )}`}
                </span>
              </div>
              {pickableProjects.length > 0 ? (
                <div className="flex items-center gap-2">
                  <div className="min-w-0 flex-1">
                    <Input
                      type="text"
                      role="searchbox"
                      size="sm"
                      value={query}
                      aria-label={gt`Filter projects`}
                      placeholder={gt`Filter projects...`}
                      onChange={(event) => setQuery(event.target.value)}
                      onKeyDown={(event) => {
                        if (
                          event.key !== "Escape" ||
                          event.nativeEvent.isComposing ||
                          event.keyCode === 229
                        )
                          return;
                        if (!query && !event.repeat) return;
                        event.stopPropagation();
                        setQuery("");
                      }}
                    />
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant={showUnassignedOnly ? "default" : "outline"}
                    aria-pressed={showUnassignedOnly}
                    onClick={handleToggleUnassignedOnly}
                    className="shrink-0"
                  >
                    <ListFilterIcon aria-hidden />
                    {gt`Unassigned (${{ count: unassignedCount }})`}
                  </Button>
                </div>
              ) : null}
              <div className="h-60 rounded-lg border border-border/70 bg-muted/20">
                <ScrollArea scrollFade>
                  {pickableProjects.length === 0 ? (
                    <p className="px-3 py-8 text-center text-xs text-muted-foreground">
                      <T>Add projects to your workspace to assign them here.</T>
                    </p>
                  ) : isFiltering ? (
                    filteredProjects.length === 0 ? (
                      <p className="px-3 py-8 text-center text-xs text-muted-foreground">
                        {showUnassignedOnly && normalizedQuery.length === 0 ? (
                          <T>All projects are already assigned to collections.</T>
                        ) : (
                          <T>No matching projects.</T>
                        )}
                      </p>
                    ) : (
                      <div className="flex flex-col gap-0.5 p-1">
                        {filteredProjects.map((group) => {
                          const checked = selectedKeySet.has(group.projectKey);
                          const owner = findCollectionForProject(collections, group.projectKey);
                          const inOtherCollection =
                            owner !== null && owner.id !== collection?.id ? owner : null;
                          return (
                            <button
                              key={group.projectKey}
                              type="button"
                              role="checkbox"
                              aria-checked={checked}
                              onClick={() => toggleProjectKey(group.projectKey)}
                              className={cn(
                                "flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-left outline-none transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                                checked && "bg-accent/40",
                              )}
                            >
                              <CheckboxMark checked={checked} />
                              <ProjectFavicon
                                project={group}
                                fallbackProjects={groupIconFallbacks(group.memberProjects, group)}
                                className="size-4 shrink-0"
                              />
                              <span className="min-w-0 flex-1 truncate text-sm text-foreground">
                                {group.displayName}
                              </span>
                              {inOtherCollection ? (
                                <span className="max-w-32 shrink-0 truncate rounded-sm bg-muted px-1.5 py-0.5 text-2xs text-muted-foreground">
                                  {gt`In ${{ collection: inOtherCollection.name }}`}
                                </span>
                              ) : null}
                            </button>
                          );
                        })}
                      </div>
                    )
                  ) : (
                    <div className="flex flex-col gap-0.5 p-1">
                      {visibleSelectedGroups.length > 0 ? (
                        <DndContext
                          sensors={sensors}
                          collisionDetection={closestCenter}
                          modifiers={[restrictToVerticalAxis, restrictToParentElement]}
                          onDragEnd={handleSelectedDragEnd}
                        >
                          <SortableContext
                            items={visibleSelectedKeys}
                            strategy={verticalListSortingStrategy}
                          >
                            <div className="flex flex-col gap-0.5">
                              {visibleSelectedGroups.map((group, index) => (
                                <SortableSelectedProjectRow
                                  key={group.projectKey}
                                  group={group}
                                  canReorder={visibleSelectedGroups.length > 1}
                                  isFirst={index === 0}
                                  isLast={index === visibleSelectedGroups.length - 1}
                                  onToggle={() => toggleProjectKey(group.projectKey)}
                                  onMoveUp={() => moveSelectedProject(group.projectKey, "up")}
                                  onMoveDown={() => moveSelectedProject(group.projectKey, "down")}
                                />
                              ))}
                            </div>
                          </SortableContext>
                        </DndContext>
                      ) : null}
                      {visibleSelectedGroups.length > 0 && unselectedProjects.length > 0 ? (
                        <div className="my-1 border-t border-border/50" />
                      ) : null}
                      {unselectedProjects.map((group) => {
                        const owner = findCollectionForProject(collections, group.projectKey);
                        const inOtherCollection =
                          owner !== null && owner.id !== collection?.id ? owner : null;
                        return (
                          <button
                            key={group.projectKey}
                            type="button"
                            role="checkbox"
                            aria-checked={false}
                            onClick={() => toggleProjectKey(group.projectKey)}
                            className="flex w-full cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-left outline-none transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                          >
                            <CheckboxMark checked={false} />
                            <ProjectFavicon
                              project={group}
                              fallbackProjects={groupIconFallbacks(group.memberProjects, group)}
                              className="size-4 shrink-0"
                            />
                            <span className="min-w-0 flex-1 truncate text-sm text-foreground">
                              {group.displayName}
                            </span>
                            {inOtherCollection ? (
                              <span className="max-w-32 shrink-0 truncate rounded-sm bg-muted px-1.5 py-0.5 text-2xs text-muted-foreground">
                                {gt`In ${{ collection: inOtherCollection.name }}`}
                              </span>
                            ) : null}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </ScrollArea>
              </div>
              {hiddenPreservedKeys.length > 0 ? (
                <p className="text-2xs text-muted-foreground">
                  {gt`${plural(
                    { count: hiddenPreservedKeys.length },
                    {
                      one: part`${{ count: hiddenPreservedKeys.length }} archived or offline project in this collection will be kept.`,
                      other: part`${{ count: hiddenPreservedKeys.length }} archived or offline projects in this collection will be kept.`,
                    },
                  )}`}
                </p>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/35 px-3 py-2 text-xs text-muted-foreground">
              <span className="min-w-0 flex-1 leading-relaxed">
                {boringSidebarEnabled ? (
                  <T>
                    Project folders mode is active: this collection appears as a collapsible folder
                    above its projects in the sidebar.
                  </T>
                ) : (
                  <T>
                    Inbox mode is active: collections filter threads from the project picker. Enable
                    Project folders to view them as a nested tree.
                  </T>
                )}
              </span>
              {!boringSidebarEnabled ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => void persistClientSettingsPatch({ boringSidebarEnabled: true })}
                >
                  <T>Use Project folders</T>
                </Button>
              ) : null}
            </div>
          </div>
        </DialogPanel>
        <DialogFooter>
          {mode === "edit" && collection ? (
            <div className="mr-auto">
              <Button
                type="button"
                variant="destructive-outline"
                disabled={saving}
                onClick={() => void handleDelete()}
              >
                <Trash2Icon aria-hidden />
                <T>Delete</T>
              </Button>
            </div>
          ) : null}
          <DialogClose render={<Button type="button" variant="outline" />}>
            <T>Cancel</T>
          </DialogClose>
          <Button type="submit" disabled={!canSave}>
            {mode === "create" ? (
              <T>Create</T>
            ) : saving ? (
              <T>Saving…</T>
            ) : (
              <T context="verb, saves collection changes">Save</T>
            )}
          </Button>
        </DialogFooter>
      </form>
      {iconPickerOpen ? (
        <Suspense fallback={null}>
          <ProjectIconPickerDialog
            current={icon}
            projectName={trimmedName || collection?.name || gt`Collection`}
            title={<T>Choose collection icon</T>}
            defaultColor={legacyColor ?? undefined}
            open
            onOpenChange={setIconPickerOpen}
            onSelect={(nextIcon) => {
              setIcon(nextIcon);
              setLegacyColor(null);
            }}
            onReset={
              hasCustomIcon
                ? () => {
                    setIcon(null);
                    setLegacyColor(null);
                  }
                : undefined
            }
          />
        </Suspense>
      ) : null}
    </>
  );
}

export function ProjectCollectionDialog({
  open,
  mode,
  collection = null,
  initialProjectKeys = [],
  session = 0,
  onOpenChange,
  onSaved,
  onDeleted,
}: {
  readonly open: boolean;
  readonly mode: "create" | "edit";
  readonly collection?: SidebarProjectCollection | null | undefined;
  readonly initialProjectKeys?: readonly string[] | undefined;
  readonly session?: number | undefined;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSaved?: ((saved: SidebarProjectCollection) => void) | undefined;
  readonly onDeleted?: ((collectionId: string) => void) | undefined;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-lg">
        {open ? (
          <ProjectCollectionForm
            key={`${mode}:${collection?.id ?? "new"}:${session}`}
            mode={mode}
            collection={collection}
            initialProjectKeys={initialProjectKeys}
            onClose={() => onOpenChange(false)}
            onSaved={onSaved}
            onDeleted={onDeleted}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

function CollectionPreviewFavicons({
  projects,
}: {
  readonly projects: readonly SidebarProjectSnapshot[];
}) {
  if (projects.length === 0) return null;
  return (
    <span className="flex shrink-0 items-center">
      {projects.slice(0, 4).map((project, index) => (
        <span
          key={project.projectKey}
          className={cn(
            "flex",
            index > 0 && "-ml-1 rounded-[25%] bg-background ring-2 ring-background",
          )}
        >
          <ProjectFavicon
            project={project}
            fallbackProjects={groupIconFallbacks(project.memberProjects, project)}
            className="size-3.5"
          />
        </span>
      ))}
    </span>
  );
}

function ManageProjectCollectionsBody({ onClose }: { readonly onClose: () => void }) {
  const gt = useGT();
  const boringSidebarEnabled = useClientSettings((settings) => settings.boringSidebarEnabled);
  const boringSidebarMultilineRows = useClientSettings(
    (settings) => settings.boringSidebarMultilineRows,
  );
  const rawCollections = useClientSettings((settings) => settings.sidebarProjectCollections);
  const collections = normalizeProjectCollections(rawCollections);
  const connectedSyncCount = useConnectedCollectionSyncCount();
  const projectGroups = useSidebarProjectGroups();
  const projectByKey = new Map(projectGroups.map((group) => [group.projectKey, group] as const));

  const [editorState, setEditorState] = useState<{
    readonly mode: "create" | "edit";
    readonly collectionId: string | null;
    readonly session: number;
  } | null>(null);

  const editingCollection =
    editorState?.mode === "edit" && editorState.collectionId !== null
      ? (collections.find((entry) => entry.id === editorState.collectionId) ?? null)
      : null;

  const openCreate = () =>
    setEditorState((current) => ({
      mode: "create",
      collectionId: null,
      session: (current?.session ?? 0) + 1,
    }));

  const openEdit = (collectionId: string) =>
    setEditorState((current) => ({
      mode: "edit",
      collectionId,
      session: (current?.session ?? 0) + 1,
    }));

  const handleMove = (collectionId: string, direction: "up" | "down") => {
    void mutateProjectCollections((current, now) =>
      moveProjectCollectionState(current, collectionId, direction, now),
    );
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <T>Project collections</T>
        </DialogTitle>
        <DialogDescription>
          <T>
            Organize related projects into collections and choose how the sidebar displays them.
          </T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel className="flex min-h-0 flex-col">
        <div className="flex min-h-0 flex-col gap-4">
          <div className="flex flex-col gap-2.5 rounded-lg border border-border/70 bg-muted/25 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-xs font-medium text-foreground">
                  <T>Sidebar display mode</T>
                </div>
                <p className="text-xs text-muted-foreground">
                  {boringSidebarEnabled ? (
                    <T>Collapsible 3-level tree: Collection → Project → Thread.</T>
                  ) : (
                    <T>
                      Flat thread inbox; use collections in the project picker to filter threads.
                    </T>
                  )}
                </p>
              </div>
              <ToggleGroup
                aria-label={gt`Sidebar display mode`}
                variant="segmented"
                value={[boringSidebarEnabled ? "folders" : "inbox"]}
                onValueChange={(next) => {
                  const mode = next[0];
                  if (mode === "inbox" || mode === "folders") {
                    void persistClientSettingsPatch({ boringSidebarEnabled: mode === "folders" });
                  }
                }}
              >
                <Toggle value="inbox">
                  <T>Inbox</T>
                </Toggle>
                <Toggle value="folders">
                  <T>Project folders</T>
                </Toggle>
              </ToggleGroup>
            </div>
            {boringSidebarEnabled ? (
              <div className="flex items-center justify-between gap-3 border-t border-border/50 pt-2.5">
                <div className="min-w-0">
                  <div className="text-xs font-medium text-foreground">
                    <T>Two-line folder rows</T>
                  </div>
                  <p className="text-2xs text-muted-foreground">
                    <T>Show metadata below the title inside folder threads.</T>
                  </p>
                </div>
                <Switch
                  checked={boringSidebarMultilineRows}
                  onCheckedChange={(checked) =>
                    void persistClientSettingsPatch({
                      boringSidebarMultilineRows: Boolean(checked),
                    })
                  }
                  aria-label={gt`Two-line folder rows`}
                />
              </div>
            ) : null}
          </div>

          <div className="flex min-h-0 flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="text-xs font-medium text-muted-foreground">
                  <T>
                    Collections (<Var>{collections.length}</Var>)
                  </T>
                </span>
                {connectedSyncCount > 1 ? (
                  <span className="rounded-sm bg-muted px-1.5 py-0.5 text-2xs text-muted-foreground">
                    {gt`${plural(
                      { count: connectedSyncCount },
                      {
                        one: part`Synced across ${{ count: connectedSyncCount }} environment`,
                        other: part`Synced across ${{ count: connectedSyncCount }} environments`,
                      },
                    )}`}
                  </span>
                ) : null}
              </div>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={collections.length >= MAX_SIDEBAR_PROJECT_COLLECTIONS}
                onClick={openCreate}
              >
                <PlusIcon aria-hidden />
                <T>New collection</T>
              </Button>
            </div>

            {collections.length === 0 ? (
              <div className="flex flex-col items-center gap-2.5 rounded-lg border border-dashed border-border px-4 py-8 text-center">
                <FolderPlusIcon aria-hidden className="size-6 text-muted-foreground/70" />
                <div className="space-y-1">
                  <p className="text-sm font-medium text-foreground">
                    <T>No project collections yet</T>
                  </p>
                  <p className="max-w-sm text-xs text-muted-foreground">
                    <T>
                      Create a collection like Frontend or Mobile to group existing projects under
                      one collapsible folder while keeping every project and thread intact.
                    </T>
                  </p>
                </div>
                <Button type="button" size="sm" variant="outline" onClick={openCreate}>
                  <PlusIcon aria-hidden />
                  <T>New collection</T>
                </Button>
              </div>
            ) : (
              <div className="max-h-64 rounded-lg border border-border/70">
                <ScrollArea scrollFade>
                  <div className="flex flex-col divide-y divide-border/50">
                    {collections.map((collection, index) => {
                      const memberGroups = collection.projectKeys.flatMap((key) => {
                        const found = projectByKey.get(key);
                        return found && !found.archived ? [found] : [];
                      });
                      return (
                        <div
                          key={collection.id}
                          className="flex items-center gap-2.5 px-3 py-2.5 transition-colors hover:bg-muted/30"
                        >
                          <ProjectCollectionIcon
                            icon={collection.icon}
                            color={collection.color}
                            className="size-4"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-sm font-medium text-foreground">
                              {collection.name}
                            </div>
                            <div className="text-xs text-muted-foreground">
                              {gt`${plural(
                                { count: collection.projectKeys.length },
                                {
                                  "=0": "No projects",
                                  one: part`${{ count: collection.projectKeys.length }} project`,
                                  other: part`${{ count: collection.projectKeys.length }} projects`,
                                },
                              )}`}
                            </div>
                          </div>
                          <CollectionPreviewFavicons projects={memberGroups} />
                          <div className="flex shrink-0 items-center gap-0.5">
                            <Button
                              type="button"
                              size="icon-xs"
                              variant="ghost-muted"
                              disabled={index === 0}
                              aria-label={gt`Move ${{ collection: collection.name }} up`}
                              onClick={() => handleMove(collection.id, "up")}
                            >
                              <ArrowUpIcon aria-hidden />
                            </Button>
                            <Button
                              type="button"
                              size="icon-xs"
                              variant="ghost-muted"
                              disabled={index === collections.length - 1}
                              aria-label={gt`Move ${{ collection: collection.name }} down`}
                              onClick={() => handleMove(collection.id, "down")}
                            >
                              <ArrowDownIcon aria-hidden />
                            </Button>
                            <Button
                              type="button"
                              size="icon-xs"
                              variant="ghost-muted"
                              aria-label={gt`Edit ${{ collection: collection.name }}`}
                              onClick={() => openEdit(collection.id)}
                            >
                              <PencilIcon aria-hidden />
                            </Button>
                            <Button
                              type="button"
                              size="icon-xs"
                              variant="ghost-muted"
                              aria-label={gt`Delete ${{ collection: collection.name }}`}
                              onClick={() =>
                                void deleteProjectCollectionAndClearScope(collection.id)
                              }
                            >
                              <Trash2Icon aria-hidden />
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </ScrollArea>
              </div>
            )}
          </div>
        </div>
      </DialogPanel>
      <DialogFooter variant="bare">
        <Button type="button" onClick={onClose}>
          <T>Done</T>
        </Button>
      </DialogFooter>

      <ProjectCollectionDialog
        open={editorState !== null}
        mode={editorState?.mode ?? "create"}
        collection={editingCollection}
        session={editorState?.session ?? 0}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setEditorState(null);
        }}
      />
    </>
  );
}

export function ManageProjectCollectionsDialog({
  open,
  onOpenChange,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-xl">
        {open ? <ManageProjectCollectionsBody onClose={() => onOpenChange(false)} /> : null}
      </DialogPopup>
    </Dialog>
  );
}
