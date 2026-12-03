import { createContext, useContext, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

export function usePreviewHeaderSlots() {
  const [status, setStatus] = useState<HTMLSpanElement | null>(null);
  const [actions, setActions] = useState<HTMLSpanElement | null>(null);
  return { status, actions, setStatus, setActions };
}
const PreviewHeaderSlots = createContext<ReturnType<typeof usePreviewHeaderSlots> | null>(null);

export function PreviewHeaderItem({
  slot,
  children,
}: {
  slot: "status" | "actions";
  children: ReactNode;
}) {
  const header = useContext(PreviewHeaderSlots);
  if (!header) return children;
  const element = header[slot];
  return element ? createPortal(children, element) : null;
}

export function PreviewFileSurface({
  slots,
  children,
}: {
  slots: ReturnType<typeof usePreviewHeaderSlots> | null;
  children: ReactNode;
}) {
  return (
    <PreviewHeaderSlots value={slots}>
      <div
        data-file-preview-surface=""
        className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background"
      >
        {children}
      </div>
    </PreviewHeaderSlots>
  );
}
