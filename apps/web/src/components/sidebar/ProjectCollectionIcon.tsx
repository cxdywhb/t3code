import type { ProjectIconColor, ProjectIconOverride } from "@t3tools/contracts";
import { FolderIcon, FolderOpenIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { projectIconColorClassName } from "../../projectIconColors";
import { ProjectIconOverrideGlyph } from "../ProjectFavicon";

export function ProjectCollectionIcon({
  icon,
  color,
  open = false,
  className,
  defaultColorClassName = "text-muted-foreground",
}: {
  readonly icon?: ProjectIconOverride | null | undefined;
  readonly color?: ProjectIconColor | null | undefined;
  readonly open?: boolean | undefined;
  readonly className?: string | undefined;
  readonly defaultColorClassName?: string | undefined;
}) {
  if (icon) {
    return <ProjectIconOverrideGlyph icon={icon} className={cn("size-4 shrink-0", className)} />;
  }
  const colorClass = color ? projectIconColorClassName(color) : defaultColorClassName;
  const Icon = open ? FolderOpenIcon : FolderIcon;
  return <Icon aria-hidden className={cn("size-4 shrink-0", colorClass, className)} />;
}
