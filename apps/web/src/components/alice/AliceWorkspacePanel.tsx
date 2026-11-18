import type { ReactNode } from "react";
import { useGT } from "gt-react";
import { XIcon } from "lucide-react";

import { useMediaQuery } from "../../hooks/useMediaQuery";
import { Button } from "../ui/button";
import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "../ui/sheet";

export function AliceWorkspacePanel({
  title,
  children,
  onClose,
}: {
  readonly title: string;
  readonly children: ReactNode;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const sideBySide = useMediaQuery("lg");
  if (sideBySide) {
    return (
      <aside
        aria-label={title}
        className="flex min-h-0 w-[min(42vw,28rem)] min-w-72 shrink-0 flex-col border-s"
      >
        <div className="flex shrink-0 items-center justify-between gap-2 px-4 py-2">
          <h2 className="text-sm font-semibold">{title}</h2>
          <Button variant="ghost" size="icon-sm" aria-label={gt("Close")} onClick={onClose}>
            <XIcon />
          </Button>
        </div>
        {children}
      </aside>
    );
  }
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
