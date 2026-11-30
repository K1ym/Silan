import type { ReactNode } from "react";

import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "../ui/sheet";
import { SilanPaperHeader } from "./SilanPaper";

export function SilanWorkspacePanel({
  title,
  eyebrow,
  lead,
  children,
  onClose,
}: {
  readonly title: string;
  readonly eyebrow?: ReactNode;
  readonly lead?: ReactNode;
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
      <SheetPopup
        initialFocus={false}
        data-silan-paper-sheet=""
        className="w-[min(92vw,34rem)] max-w-[34rem]"
      >
        <SheetHeader className="sr-only">
          <SheetTitle>{title}</SheetTitle>
        </SheetHeader>
        <SilanPaperHeader
          compact
          cornerFlower
          eyebrow={eyebrow ?? "Silan"}
          title={title}
          lead={lead}
        />
        {children}
      </SheetPopup>
    </Sheet>
  );
}
