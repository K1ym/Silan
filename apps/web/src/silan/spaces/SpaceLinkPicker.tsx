import { useState } from "react";

import { Button } from "../../components/ui/button";
import {
  Combobox,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "../../components/ui/combobox";
import { filterLinkableSpaceItems } from "./silanSpaces.logic";

export function SpaceLinkPicker<T>({
  items,
  getId,
  getLabel,
  triggerLabel,
  triggerAriaLabel,
  searchPlaceholder,
  emptyLabel,
  noMatchLabel,
  onSelect,
  align = "end",
}: {
  readonly items: ReadonlyArray<T>;
  readonly getId: (item: T) => string;
  readonly getLabel: (item: T) => string;
  readonly triggerLabel: string;
  readonly triggerAriaLabel: string;
  readonly searchPlaceholder: string;
  readonly emptyLabel: string;
  readonly noMatchLabel: string;
  readonly onSelect: (item: T) => void;
  readonly align?: "start" | "end";
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const filtered = filterLinkableSpaceItems(items, query, getLabel);
  const ids = filtered.map(getId);

  return (
    <Combobox
      items={ids}
      filteredItems={ids}
      filter={null}
      autoHighlight
      value={null}
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (!nextOpen) setQuery("");
      }}
      onValueChange={(selectedId) => {
        if (!selectedId) return;
        const match = items.find((item) => getId(item) === selectedId);
        if (match) {
          onSelect(match);
          setOpen(false);
          setQuery("");
        }
      }}
    >
      <ComboboxTrigger
        render={
          <Button size="xs" variant="ghost" aria-label={triggerAriaLabel}>
            <span>{triggerLabel}</span>
          </Button>
        }
      />
      <ComboboxPopup align={align} side="bottom" className="w-72">
        <ComboboxSearchInput
          aria-label={searchPlaceholder}
          placeholder={searchPlaceholder}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <ComboboxList className="max-h-64">
          {filtered.length === 0 ? (
            <p className="px-2.5 py-2 text-xs text-muted-foreground">
              {query.trim().length > 0 ? noMatchLabel : emptyLabel}
            </p>
          ) : (
            filtered.map((item, index) => (
              <ComboboxItem key={ids[index]} hideIndicator index={index} value={ids[index]}>
                <span className="min-w-0 flex-1 truncate">{getLabel(item)}</span>
              </ComboboxItem>
            ))
          )}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  );
}
