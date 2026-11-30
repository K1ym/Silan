/* oxlint-disable react/exhaustive-effect-dependencies, react/set-state-in-effect -- The roving menu measures the active native button after its children change. */
import { Check } from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { imeComposing } from "../core/keyboard.ts";
import { usePopoverDismiss } from "./Popover.tsx";

export function MenuList({
  children,
  className = "",
  label,
  autoFocus = false,
  resetKey,
}: {
  children: ReactNode;
  className?: string | undefined;
  label?: string | undefined;
  /** Menus opened from a control take focus so the keyboard drives them
   *  immediately; menus that hang off a live caret must not. */
  autoFocus?: boolean | undefined;
  /** What the items are drawn for — a search's words: when it changes, the
   *  first item is highlighted again. */
  resetKey?: string | undefined;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [active, setActive] = useState(0);
  const dismiss = usePopoverDismiss();
  const baseId = useId();
  const named = useRef(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Restore browser focus after applying the editor transaction.
  useEffect(() => setActive(0), [resetKey]);

  const items = useCallback(
    () => [
      ...(ref.current?.querySelectorAll<HTMLButtonElement>("[data-menu-item]:not([disabled])") ??
        []),
    ],
    [],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Restore browser focus after applying the editor transaction.
  useEffect(() => {
    if (autoFocus) ref.current?.focus({ preventScroll: true });
  }, [autoFocus]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Synchronize the editor with the rendered DOM and native selection.
  useEffect(() => {
    const list = items();
    list.forEach((item, index) => {
      // Items come and go as a search narrows them: each keeps the id it got.
      if (!item.id) item.id = `${baseId}-${(named.current += 1)}`;
      item.classList.toggle("is-active", index === active);
    });
    const current = list[Math.min(active, list.length - 1)];
    current?.scrollIntoView({ block: "nearest" });
    // The list and the search field in it, whichever has the focus.
    for (const holder of [ref.current, ...(ref.current?.querySelectorAll("input") ?? [])]) {
      if (!holder) continue;
      if (current) holder.setAttribute("aria-activedescendant", current.id);
      else holder.removeAttribute("aria-activedescendant");
    }
  }, [active, baseId, children, items]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (imeComposing(event)) return;
    if (event.key === "Tab") {
      if (!dismiss) return;
      event.preventDefault();
      dismiss("tab");
      return;
    }
    const list = items();
    if (!list.length) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      setActive((index) => (index + delta + list.length) % list.length);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      list[Math.min(active, list.length - 1)]?.click();
    }
  };

  return (
    <div
      ref={ref}
      className={`menu ${className}`}
      role="menu"
      aria-label={label}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      onPointerMove={(event) => {
        const item = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-menu-item]");
        if (!item) return;
        const index = items().indexOf(item);
        if (index >= 0) setActive(index);
      }}
    >
      {children}
    </div>
  );
}

export function MenuItem({
  icon,
  label,
  hint,
  description,
  tone,
  selected,
  disabled,
  onSelect,
}: {
  icon?: ReactNode;
  label: ReactNode;
  hint?: ReactNode;
  description?: string | undefined;
  tone?: "danger" | undefined;
  selected?: boolean | undefined;
  disabled?: boolean | undefined;
  onSelect(): void;
}) {
  return (
    <button
      type="button"
      data-menu-item
      role="menuitem"
      tabIndex={-1}
      className={`menu__item ${tone === "danger" ? "is-danger" : ""} ${selected ? "is-selected" : ""}`}
      disabled={disabled}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onSelect}
    >
      {icon ? <span className="menu__icon">{icon}</span> : null}
      <span className="menu__copy">
        <span className="menu__label">{label}</span>
        {description ? <span className="menu__description">{description}</span> : null}
      </span>
      {hint ? <span className="menu__hint">{hint}</span> : null}
      {!hint && selected ? (
        <span className="menu__hint">
          <Check size={14} />
        </span>
      ) : null}
    </button>
  );
}

export function MenuDivider() {
  return <div className="menu__divider" role="separator" />;
}
