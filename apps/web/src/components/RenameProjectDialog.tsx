import { useId, useRef, useState } from "react";
import { T, useGT } from "gt-react";

import { useProjectGroupUpdate } from "../hooks/useProjectGroupUpdate";
import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import { projectGroupTitleNeedsUpdate } from "./settings/ProjectSettingsPanel.logic";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { toastManager } from "./ui/toast";

// Mounted only while open, so each open starts from the current project name.
function RenameProjectForm({
  group,
  onSaveStart,
}: {
  readonly group: SidebarProjectSnapshot;
  readonly onSaveStart: () => () => void;
}) {
  const gt = useGT();
  const id = useId();
  const [title, setTitle] = useState(group.displayName);
  const [edited, setEdited] = useState(false);
  const [saving, setSaving] = useState(false);
  const { updateProjectGroup } = useProjectGroupUpdate();
  const trimmedTitle = title.trim();
  const canSave = !saving && trimmedTitle !== "";

  const save = async () => {
    if (saving) return;
    if (!trimmedTitle) {
      toastManager.add({ type: "warning", title: gt`Project title cannot be empty` });
      return;
    }
    const onDone = onSaveStart();
    if (!projectGroupTitleNeedsUpdate(group.memberProjects, trimmedTitle, edited)) {
      onDone();
      return;
    }
    setSaving(true);
    const result = await updateProjectGroup(
      group.memberProjects,
      { title: trimmedTitle },
      gt`Failed to rename project`,
    );
    setSaving(false);
    if (result._tag === "Success") {
      onDone();
    }
  };

  return (
    <form
      className="flex min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <DialogHeader>
        <DialogTitle>
          <T>Rename project</T>
        </DialogTitle>
      </DialogHeader>
      <DialogPanel>
        <div className="grid gap-1.5">
          <Label htmlFor={id}>
            <T>Name</T>
          </Label>
          <Input
            id={id}
            value={title}
            onChange={(event) => {
              setEdited(true);
              setTitle(event.target.value);
            }}
            onFocus={(event) => event.currentTarget.select()}
            disabled={saving}
            required
            autoFocus
          />
        </div>
      </DialogPanel>
      <DialogFooter>
        <DialogClose render={<Button type="button" variant="outline" />}>
          <T>Cancel</T>
        </DialogClose>
        <Button type="submit" disabled={!canSave}>
          {saving ? gt`Saving…` : gt`Save`}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function RenameProjectDialog({
  group,
  session,
  onOpenChange,
}: {
  readonly group: SidebarProjectSnapshot | null;
  readonly session: number;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const openingRef = useRef(0);
  const handleOpenChange = (nextOpen: boolean) => {
    openingRef.current += 1;
    onOpenChange(nextOpen);
  };

  return (
    <Dialog open={group !== null} onOpenChange={handleOpenChange}>
      <DialogPopup className="max-w-md">
        {group ? (
          <RenameProjectForm
            key={`${group.projectKey}:${session}`}
            group={group}
            onSaveStart={() => {
              const opening = openingRef.current;
              return () => {
                if (openingRef.current === opening) handleOpenChange(false);
              };
            }}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}
