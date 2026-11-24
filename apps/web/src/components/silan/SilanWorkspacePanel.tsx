import type { ReactNode } from "react";

import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "../ui/sheet";

export function SilanWorkspacePanel({
  title,
  children,
  onClose,
}: {
  readonly title: string;
  readonly children: ReactNode;
  readonly onClose: () => void;
}) {
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetPopup>
        <SheetHeader>
          <SheetTitle>{title}</SheetTitle>
        </SheetHeader>
        {children}
      </SheetPopup>
    </Sheet>
  );
}
