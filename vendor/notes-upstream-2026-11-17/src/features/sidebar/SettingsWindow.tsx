import { TEXT_SIZES, THEMES } from "../../../schema";
import { Popover } from "../../components/Popover";
import type { TextSize, ThemePreference } from "../../core/types";
import type { AnchorRect } from "../../hooks/useAnchoredPosition";
import { useWorkspace } from "../../app/workspace-context";
import { PAGE_FONTS } from "../editor/page-decoration";

const THEME_LABELS: Record<ThemePreference, string> = { system: "System", light: "Light", dark: "Dark" };
const TEXT_SIZE_LABELS: Record<TextSize, string> = { small: "Small", default: "Default", large: "Large" };

/** Settings, opening up from the gear at the sidebar's foot: the choices
 *  that stand for the member on every page and every device. The theme,
 *  drawn as three small windows; how big a page's words are; the face of
 *  every page that hasn't chosen one; and whether misspelled words are
 *  marked. Each applies as it is picked, so the page behind the window is
 *  its preview, and rides in the member's settings record, as the rest of
 *  their preferences do. */
export function SettingsWindow({ anchor, onClose }: { anchor: AnchorRect | null; onClose(): void }) {
  const { preferences, setPreference } = useWorkspace();
  return (
    <Popover open anchor={anchor} placement="top-start" className="pop--window" role="dialog" label="Settings" onDismiss={onClose}>
      <div className="settings">
        <div className="settings__themes" role="radiogroup" aria-label="Theme">
          {THEMES.map((theme) => (
            <label key={theme} className={`settings__theme ${preferences.theme === theme ? "is-selected" : ""}`}>
              <input
                type="radio"
                name="settings-theme"
                className="settings__input"
                checked={preferences.theme === theme}
                autoFocus={preferences.theme === theme}
                onChange={() => setPreference("theme", theme)}
              />
              <span className={`settings__shot settings__shot--${theme}`} aria-hidden="true">
                <Window />
                {theme === "system" ? <span className="settings__shot-dark"><Window /></span> : null}
              </span>
              {THEME_LABELS[theme]}
            </label>
          ))}
        </div>
        <div className="settings__rows">
          <div className="settings__row">
            <span id="settings-text-size">Text size</span>
            <div className="settings__seg" role="radiogroup" aria-labelledby="settings-text-size">
              {TEXT_SIZES.map((size) => (
                <label key={size} className={`settings__option ${preferences.text_size === size ? "is-selected" : ""}`} title={TEXT_SIZE_LABELS[size]}>
                  <input
                    type="radio"
                    name="settings-text-size"
                    className="settings__input"
                    aria-label={TEXT_SIZE_LABELS[size]}
                    checked={preferences.text_size === size}
                    onChange={() => setPreference("text_size", size)}
                  />
                  <span className={`settings__size--${size}`} aria-hidden="true">A</span>
                </label>
              ))}
            </div>
          </div>
          <div className="settings__row">
            <span id="settings-font">Font</span>
            <div className="settings__seg" role="radiogroup" aria-labelledby="settings-font">
              {PAGE_FONTS.map(({ id, label }) => (
                <label key={id} className={`settings__option ${preferences.font === id ? "is-selected" : ""}`} title={label}>
                  <input
                    type="radio"
                    name="settings-font"
                    className="settings__input"
                    aria-label={label}
                    checked={preferences.font === id}
                    onChange={() => setPreference("font", id)}
                  />
                  <span className={`settings__face--${id}`} aria-hidden="true">Ag</span>
                </label>
              ))}
            </div>
          </div>
          <label className="settings__row">
            Spellcheck
            <input
              type="checkbox"
              role="switch"
              className="settings__switch"
              checked={preferences.spellcheck}
              onChange={(event) => setPreference("spellcheck", event.currentTarget.checked)}
            />
          </label>
        </div>
      </div>
    </Popover>
  );
}

/** A window, drawn small: its page list, and a page's title over two lines. */
function Window() {
  return (
    <>
      <span className="settings__shot-list"><i /><i /><i /></span>
      <span className="settings__shot-page"><b /><i /><i /></span>
    </>
  );
}
