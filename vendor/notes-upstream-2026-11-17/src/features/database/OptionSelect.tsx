import { MoreHorizontal, Plus, X } from "lucide-react";
import { useRef, useState, type KeyboardEvent } from "react";
import { MenuItem, MenuList } from "../../components/Menu";
import { Popover } from "../../components/Popover";
import { imeComposing } from "../../core/keyboard";
import { capitalized } from "../../core/title";
import type { DatabaseProperty, OptionColor } from "../../core/types";
import { rectOf, type AnchorRect } from "../../hooks/useAnchoredPosition";
import { OPTION_COLORS, optionColor, propertyName, propertyOptions } from "./database-model";
import { OptionTag } from "./properties";

/** What choosing options does to the database: a name typed in made one of
 *  its options, an option given another colour. */
export interface OptionEditing {
  onCreateOption(name: string): void;
  onRecolorOption(name: string, color: OptionColor): void;
}

const GROUP = "option-pick";

/** A Select's value or a Multi-select's — each option it holds as a tag, a
 *  Multi-select's in the order they were chosen — and, pressed, Notion's
 *  picker over it: the tags held, each with its ×, and a field; under them
 *  the options, a held one marked only by its tag above. A Select's takes the one pressed and closes; a
 *  Multi-select's holds it or lets it go. Typing narrows them, and a name no
 *  option has is offered as a new one, added to the options every row picks
 *  from. Enter takes the highlighted line; Backspace in an empty field lets
 *  the last tag go. Each option's ··· opens its colours. */
export function OptionSelectValue({
  property,
  value,
  readOnly,
  onChange,
  ...editing
}: OptionEditing & {
  property: DatabaseProperty;
  value: string[];
  readOnly: boolean;
  onChange(next: string[]): void;
}) {
  const cellRef = useRef<HTMLButtonElement | null>(null);
  const [anchor, setAnchor] = useState<AnchorRect | null>(null);
  const multi = property.type === "multi_select";
  const open = () => {
    const cell = cellRef.current;
    if (!cell || readOnly) return;
    // The picker lies over the cell, its tags where the cell's were.
    const rect = rectOf(cell);
    setAnchor({ ...rect, bottom: rect.top, height: 0 });
  };
  return (
    <>
      <button
        type="button"
        ref={cellRef}
        className={`db__cell db__cell--select ${multi ? "db__cell--multi" : ""}`}
        aria-label={propertyName(property)}
        aria-haspopup="dialog"
        aria-expanded={Boolean(anchor)}
        data-history-field={`property:${property.id}`}
        disabled={readOnly}
        onClick={open}
      >
        {value.map((name) => <OptionTag key={name} property={property} value={name} />)}
      </button>
      <Popover
        open={Boolean(anchor)}
        anchor={anchor}
        placement="bottom-start"
        gap={0}
        role="dialog"
        label={propertyName(property)}
        group={GROUP}
        onDismiss={() => setAnchor(null)}
      >
        <OptionPicker
          property={property}
          value={value}
          width={anchor?.width ?? 0}
          onChange={(next) => {
            onChange(next);
            if (!multi) setAnchor(null);
          }}
          {...editing}
        />
      </Popover>
    </>
  );
}

function OptionPicker({
  property,
  value,
  width,
  onChange,
  onCreateOption,
  onRecolorOption,
}: OptionEditing & {
  property: DatabaseProperty;
  value: string[];
  width: number;
  onChange(next: string[]): void;
}) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [colors, setColors] = useState<{ name: string; anchor: AnchorRect } | null>(null);
  const multi = property.type === "multi_select";
  const options = propertyOptions(property);
  const wanted = query.trim();
  const needle = wanted.toLocaleLowerCase();
  const shown = needle ? options.filter((option) => option.toLocaleLowerCase().includes(needle)) : options;
  // A name is new when no option is it, as people read names: "done" is "Done".
  const fresh = wanted && !options.some((option) => option.toLocaleLowerCase() === needle) ? wanted : null;
  const lines = fresh ? [...shown, fresh] : shown;
  const at = Math.min(active, lines.length - 1);

  const choose = (name: string) => {
    if (!multi) onChange([name]);
    else onChange(value.includes(name) ? value.filter((item) => item !== name) : [...value, name]);
  };
  const take = (index: number) => {
    const name = lines[index];
    if (name === undefined) return;
    if (name === fresh) {
      onCreateOption(name);
      onChange(multi ? [...value, name] : [name]);
    } else {
      choose(name);
    }
    setQuery("");
    setActive(0);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (imeComposing(event)) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (lines.length) setActive((at + (event.key === "ArrowDown" ? 1 : -1) + lines.length) % lines.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      take(at);
    } else if (event.key === "Backspace" && !query && value.length) {
      event.preventDefault();
      onChange(value.slice(0, -1));
    }
  };

  return (
    // Notion's width: the cell's, within a concise range; the tags held wrap.
    <div className="multi-pick" style={{ width: Math.min(280, Math.max(200, width)) }}>
      <div className="multi-pick__head">
        {value.map((name) => (
          <span key={name} className="tag multi-pick__tag" data-tone={optionColor(property, name)}>
            <span className="tag__label">{name}</span>
            <button
              type="button"
              className="multi-pick__remove"
              aria-label={`Remove ${name}`}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onChange(value.filter((item) => item !== name))}
            >
              <X size={12} />
            </button>
          </span>
        ))}
        <input
          className="multi-pick__field"
          value={query}
          autoFocus
          spellCheck={false}
          aria-label={`Find or add an option of ${propertyName(property)}`}
          placeholder={value.length ? "" : "Search for an option…"}
          onChange={(event) => { setQuery(event.target.value); setActive(0); }}
          onKeyDown={onKeyDown}
        />
      </div>
      {lines.length ? (
        <div className="multi-pick__options" role="listbox" aria-multiselectable={multi} aria-label="Options">
          {lines.map((name, index) => {
            const isNew = name === fresh;
            const held = !isNew && value.includes(name);
            return (
              <div
                key={isNew ? "\u0000new" : name}
                className={`multi-pick__line ${index === at ? "is-active" : ""} ${colors?.name === name ? "is-open" : ""}`}
                onPointerMove={() => setActive(index)}
              >
                <button
                  type="button"
                  role="option"
                  aria-selected={held}
                  className={`menu__item ${index === at ? "is-active" : ""}`}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => take(index)}
                >
                  {isNew ? <span className="menu__icon"><Plus size={14} /></span> : null}
                  <span className="menu__copy"><OptionTag property={property} value={name} /></span>
                </button>
                {isNew ? null : (
                  <button
                    type="button"
                    className="multi-pick__more"
                    aria-label={`Edit ${name}`}
                    aria-haspopup="menu"
                    aria-expanded={colors?.name === name}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={(event) => {
                      const anchor = rectOf(event.currentTarget);
                      setColors((open) => (open?.name === name ? null : { name, anchor }));
                    }}
                  >
                    <MoreHorizontal size={14} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      ) : null}
      <Popover
        open={Boolean(colors)}
        anchor={colors?.anchor ?? null}
        placement="right-start"
        group={GROUP}
        onDismiss={() => setColors(null)}
      >
        {colors ? (
          <MenuList label={`Colors of ${colors.name}`}>
            <div className="menu__section-title">Colors</div>
            {OPTION_COLORS.map((color) => (
              <MenuItem
                key={color}
                icon={<span className="option-swatch" data-tone={color} />}
                label={capitalized(color)}
                selected={optionColor(property, colors.name) === color}
                onSelect={() => onRecolorOption(colors.name, color)}
              />
            ))}
          </MenuList>
        ) : null}
      </Popover>
    </div>
  );
}
