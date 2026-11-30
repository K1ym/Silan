import { Copy, Download } from "lucide-react";
import { MenuItem, MenuList } from "../../components/Menu.tsx";
import { Popover } from "../../components/Popover.tsx";
import type { AnchorRect } from "../../hooks/useAnchoredPosition.ts";

/** A picture's right-click menu: its bytes, copied or saved. A click opens
 *  it whole. */
export function PictureMenu({
  anchor,
  onCopy,
  onDownload,
  onClose,
}: {
  anchor: AnchorRect;
  onCopy(): void;
  onDownload(): void;
  onClose(): void;
}) {
  return (
    <Popover open anchor={anchor} placement="bottom-start" label="Image" onDismiss={onClose}>
      <MenuList label="Image" autoFocus>
        <MenuItem
          icon={<Copy size={16} />}
          label="Copy image"
          onSelect={() => {
            onClose();
            onCopy();
          }}
        />
        <MenuItem
          icon={<Download size={16} />}
          label="Download"
          onSelect={() => {
            onClose();
            onDownload();
          }}
        />
      </MenuList>
    </Popover>
  );
}
