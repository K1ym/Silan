import type { CSSProperties } from "react";
import { CheckIcon } from "lucide-react";
import { T, useGT } from "gt-react";
import {
  DEFAULT_UNIFIED_SETTINGS,
  MAX_APPEARANCE_CONTRAST,
  MAX_PANEL_ANIMATION_DURATION_MS,
  MIN_APPEARANCE_CONTRAST,
  MIN_PANEL_ANIMATION_DURATION_MS,
} from "@t3tools/contracts/settings";
import { useTheme } from "../../hooks/useTheme";
import { cn } from "../../lib/utils";
import { SILAN_THEME } from "../../silan/silanTheme";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";
import { AdvancedSettings } from "./AdvancedSettings";
import { PanelAnimationsPreview } from "./PanelAnimationsPreview";
import {
  SettingResetButton,
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { getThemeCardDefinition, previewColorsOf } from "./ThemePreviewCircles";
import { ThemeWireframe } from "./ThemeWireframe";
import { TypographySection } from "./TypographySettings";

const SILAN_THEME_CARD = getThemeCardDefinition(SILAN_THEME);
const SILAN_LIGHT_PREVIEW_COLORS = previewColorsOf(SILAN_THEME_CARD, "light")!;
const SILAN_DARK_PREVIEW_COLORS = previewColorsOf(SILAN_THEME_CARD, "dark")!;

function SilanAppearanceModeSelector() {
  const gt = useGT();
  const { appearanceMode, setAppearanceMode } = useTheme();
  const options = [
    {
      value: "system" as const,
      label: gt("System"),
      panes: [
        { colors: SILAN_LIGHT_PREVIEW_COLORS, clip: "left" as const },
        { colors: SILAN_DARK_PREVIEW_COLORS, clip: "right" as const },
      ],
    },
    {
      value: "light" as const,
      label: gt("Light"),
      panes: [{ colors: SILAN_LIGHT_PREVIEW_COLORS }],
    },
    {
      value: "dark" as const,
      label: gt("Dark"),
      panes: [{ colors: SILAN_DARK_PREVIEW_COLORS }],
    },
  ];

  return (
    <div
      aria-label={gt("Appearance")}
      className="grid grid-cols-3 gap-2.5 sm:gap-3"
      role="radiogroup"
    >
      {options.map((option) => {
        const isActive = appearanceMode === option.value;
        return (
          <button
            aria-checked={isActive}
            className={cn(
              "flex cursor-pointer flex-col items-start gap-2.5 rounded-xl border bg-card p-2 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:p-2.5",
              isActive
                ? "border-foreground/50 ring-1 ring-inset ring-foreground/20"
                : "border-border/70 hover:border-foreground/25 hover:bg-accent/20",
            )}
            key={option.value}
            role="radio"
            type="button"
            onClick={() => setAppearanceMode(option.value)}
          >
            <ThemeWireframe className="aspect-[16/10] sm:aspect-[16/9]" panes={option.panes} />
            <span className="flex w-full items-center justify-between gap-2 px-0.5">
              <span className="text-xs font-medium text-foreground">{option.label}</span>
              <span
                aria-hidden
                className={cn(
                  "flex size-4 shrink-0 items-center justify-center rounded-full border",
                  isActive
                    ? "border-foreground bg-foreground text-background"
                    : "border-muted-foreground/40",
                )}
              >
                {isActive ? <CheckIcon className="size-2.5" strokeWidth={3} /> : null}
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

export function AppearanceSettingsPanel() {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();

  const appearanceContrastRatio =
    (settings.appearanceContrast - MIN_APPEARANCE_CONTRAST) /
    (MAX_APPEARANCE_CONTRAST - MIN_APPEARANCE_CONTRAST);
  const appearanceContrastSliderStyle = {
    "--settings-slider-progress": `${appearanceContrastRatio * 100}%`,
    "--settings-slider-fill-offset": `${0.5 - appearanceContrastRatio}rem`,
  } as CSSProperties;
  const panelAnimationDurationRatio =
    (settings.panelAnimationDurationMs - MIN_PANEL_ANIMATION_DURATION_MS) /
    (MAX_PANEL_ANIMATION_DURATION_MS - MIN_PANEL_ANIMATION_DURATION_MS);
  const panelAnimationDurationSliderStyle = {
    "--settings-slider-progress": `${panelAnimationDurationRatio * 100}%`,
    "--settings-slider-fill-offset": `${0.5 - panelAnimationDurationRatio}rem`,
  } as CSSProperties;

  return (
    <SettingsPageContainer>
      <SettingsSection id="appearance" title={gt("Appearance")} variant="plain">
        <p className="-mt-1 px-3 text-xs leading-relaxed text-muted-foreground sm:px-4">
          <T>Follow your system light or dark schedule, or pin Silan to one appearance.</T>
        </p>
        <div className="px-3 pt-1 sm:px-4">
          <SilanAppearanceModeSelector />
        </div>
      </SettingsSection>

      <SettingsSection id="appearance-interface" title={gt("Interface")}>
        <SettingsRow
          {...searchableSetting("setting-appearance-contrast")}
          description={gt("Adjust the contrast of colors and borders across the interface.")}
          resetAction={
            settings.appearanceContrast !== DEFAULT_UNIFIED_SETTINGS.appearanceContrast ? (
              <SettingResetButton
                ariaLabel={gt("Reset contrast to default")}
                onClick={() =>
                  updateSettings({
                    appearanceContrast: DEFAULT_UNIFIED_SETTINGS.appearanceContrast,
                  })
                }
              />
            ) : null
          }
          control={
            <div className="flex w-full items-center gap-3 sm:w-52">
              <output
                className="min-w-12 rounded-md bg-muted px-2 py-1 text-center font-mono text-xs font-medium tabular-nums text-foreground"
                htmlFor="appearance-contrast"
              >
                {settings.appearanceContrast}%
              </output>
              <input
                aria-label={gt("Contrast")}
                className="settings-slider min-w-0 flex-1"
                id="appearance-contrast"
                max={MAX_APPEARANCE_CONTRAST}
                min={MIN_APPEARANCE_CONTRAST}
                onChange={(event) => {
                  const appearanceContrast = Number(event.currentTarget.value);
                  if (
                    Number.isInteger(appearanceContrast) &&
                    appearanceContrast >= MIN_APPEARANCE_CONTRAST &&
                    appearanceContrast <= MAX_APPEARANCE_CONTRAST
                  ) {
                    updateSettings({ appearanceContrast });
                  }
                }}
                step={5}
                style={appearanceContrastSliderStyle}
                type="range"
                value={settings.appearanceContrast}
              />
            </div>
          }
        />

        <AdvancedSettings targetIds={[searchableSetting("panel-animations").id]}>
          <SettingsRow
            {...searchableSetting("panel-animations")}
            description={gt("Set how fast panels open and close.")}
            control={
              <div className="grid w-full grid-cols-[5rem_minmax(0,1fr)] items-center gap-3 sm:w-auto sm:grid-cols-[7rem_13rem] sm:gap-4">
                <PanelAnimationsPreview durationMs={settings.panelAnimationDurationMs} />
                <div className="flex w-full items-center gap-3">
                  <output
                    className="min-w-16 rounded-md bg-muted px-2 py-1 text-center font-mono text-xs font-medium tabular-nums text-foreground"
                    htmlFor="panel-animation-duration"
                  >
                    {settings.panelAnimationDurationMs} ms
                  </output>
                  <input
                    aria-label={gt("Panel animation duration")}
                    className="settings-slider min-w-0 flex-1"
                    id="panel-animation-duration"
                    max={MAX_PANEL_ANIMATION_DURATION_MS}
                    min={MIN_PANEL_ANIMATION_DURATION_MS}
                    onChange={(event) => {
                      const panelAnimationDurationMs = Number(event.currentTarget.value);
                      if (
                        Number.isInteger(panelAnimationDurationMs) &&
                        panelAnimationDurationMs >= MIN_PANEL_ANIMATION_DURATION_MS &&
                        panelAnimationDurationMs <= MAX_PANEL_ANIMATION_DURATION_MS
                      ) {
                        updateSettings({ panelAnimationDurationMs });
                      }
                    }}
                    step={25}
                    style={panelAnimationDurationSliderStyle}
                    type="range"
                    value={settings.panelAnimationDurationMs}
                  />
                </div>
              </div>
            }
            resetAction={
              settings.panelAnimationDurationMs !==
              DEFAULT_UNIFIED_SETTINGS.panelAnimationDurationMs ? (
                <SettingResetButton
                  ariaLabel={gt("Reset panel animations to default")}
                  onClick={() =>
                    updateSettings({
                      panelAnimationDurationMs: DEFAULT_UNIFIED_SETTINGS.panelAnimationDurationMs,
                    })
                  }
                />
              ) : null
            }
          />
        </AdvancedSettings>
      </SettingsSection>

      <TypographySection />
    </SettingsPageContainer>
  );
}
