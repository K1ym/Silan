import { NATIVE_WORKSPACE_COLUMNS_SUPPORTED } from "../native/NativeWorkspaceColumns";
import Constants from "expo-constants";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Platform, View } from "react-native";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";

import { AppText as Text } from "./ui/AppText";
import { IPAD_HOME_TITLE_OFFSET } from "../lib/layoutMetrics";
import { resolveMobileStageLabel } from "../lib/mobileBranding";
import { useAndroidControlSizing } from "./ui/useAndroidControlSizing";

const BRAND_MAX_FONT_SCALE = 1.4;
const SILAN_WORDMARK_VIEWBOX = "-1.2 -114 258.12 129.6";
const SILAN_WORDMARK_ASPECT = 258.12 / 129.6;
const SILAN_WORDMARK_PATHS = [
  "M33.00 1.20L33.00 1.20Q23.16 1.20 16.20 -2.40Q9.24 -6.00 3.84 -12.84L3.84 -12.84L11.52 -20.52Q15.48 -15.00 20.64 -12.18Q25.80 -9.36 33.36 -9.36L33.36 -9.36Q40.80 -9.36 45.30 -12.60Q49.80 -15.84 49.80 -21.48L49.80 -21.48Q49.80 -26.16 47.64 -29.04Q45.48 -31.92 41.82 -33.78Q38.16 -35.64 33.84 -37.14Q29.52 -38.64 25.20 -40.38Q20.88 -42.12 17.28 -44.70Q13.68 -47.28 11.46 -51.48Q9.24 -55.68 9.24 -62.04L9.24 -62.04Q9.24 -69.12 12.66 -74.10Q16.08 -79.08 22.02 -81.78Q27.96 -84.48 35.40 -84.48L35.40 -84.48Q43.56 -84.48 50.04 -81.30Q56.52 -78.12 60.60 -72.96L60.60 -72.96L52.92 -65.28Q49.20 -69.60 44.94 -71.76Q40.68 -73.92 35.16 -73.92L35.16 -73.92Q28.44 -73.92 24.48 -70.98Q20.52 -68.04 20.52 -62.76L20.52 -62.76Q20.52 -58.56 22.74 -55.98Q24.96 -53.40 28.56 -51.60Q32.16 -49.80 36.54 -48.30Q40.92 -46.80 45.24 -45.00Q49.56 -43.20 53.16 -40.44Q56.76 -37.68 58.98 -33.30Q61.20 -28.92 61.20 -22.32L61.20 -22.32Q61.20 -11.28 53.58 -5.04Q45.96 1.20 33.00 1.20Z",
  "M85.44 0.00L74.64 0.00L74.64 -57.00L85.44 -57.00L85.44 0.00ZM80.04 -68.40L80.04 -68.40Q77.04 -68.40 75.12 -70.38Q73.20 -72.36 73.20 -75.36L73.20 -75.36Q73.20 -78.24 75.12 -80.22Q77.04 -82.20 80.04 -82.20L80.04 -82.20Q83.04 -82.20 84.96 -80.22Q86.88 -78.24 86.88 -75.36L86.88 -75.36Q86.88 -72.36 84.96 -70.38Q83.04 -68.40 80.04 -68.40Z",
  "M112.20 0.00L101.40 0.00L101.40 -85.68L112.20 -85.68L112.20 0.00Z",
  "M152.28 1.20L152.28 1.20Q144.48 1.20 138.12 -2.70Q131.76 -6.60 128.10 -13.32Q124.44 -20.04 124.44 -28.44L124.44 -28.44Q124.44 -36.84 128.10 -43.56Q131.76 -50.28 138.06 -54.24Q144.36 -58.20 152.28 -58.20L152.28 -58.20Q158.76 -58.20 163.86 -55.50Q168.96 -52.80 172.08 -48.06Q175.20 -43.32 175.56 -37.08L175.56 -37.08L175.56 -19.92Q175.20 -13.80 172.14 -9.00Q169.08 -4.20 163.98 -1.50Q158.88 1.20 152.28 1.20ZM154.08 -9.00L154.08 -9.00Q162.12 -9.00 167.04 -14.46Q171.96 -19.92 171.96 -28.44L171.96 -28.44Q171.96 -34.32 169.74 -38.70Q167.52 -43.08 163.44 -45.54Q159.36 -48.00 153.96 -48.00L153.96 -48.00Q148.56 -48.00 144.42 -45.48Q140.28 -42.96 137.94 -38.58Q135.60 -34.20 135.60 -28.56L135.60 -28.56Q135.60 -22.80 137.94 -18.42Q140.28 -14.04 144.48 -11.52Q148.68 -9.00 154.08 -9.00ZM182.16 0.00L171.24 0.00L171.24 -15.36L173.28 -29.28L171.24 -43.08L171.24 -57.00L182.16 -57.00L182.16 0.00Z",
  "M249.00 0.00L238.20 0.00L238.20 -33.24Q238.20 -39.72 234.12 -43.92Q230.04 -48.12 223.56 -48.12L223.56 -48.12Q219.24 -48.12 215.88 -46.20Q212.52 -44.28 210.60 -40.92Q208.68 -37.56 208.68 -33.24L208.68 -33.24L204.24 -35.76Q204.24 -42.24 207.12 -47.28Q210.00 -52.32 215.16 -55.26Q220.32 -58.20 226.80 -58.20L226.80 -58.20Q233.28 -58.20 238.26 -54.96Q243.24 -51.72 246.12 -46.50Q249.00 -41.28 249.00 -35.40L249.00 -35.40L249.00 0.00ZM208.68 0.00L197.88 0.00L197.88 -57.00L208.68 -57.00L208.68 0.00Z",
] as const;

const ThemedPath = withUniwind(Path);

function SilanMobileWordmark({ height }: { readonly height: number }) {
  return (
    <Svg
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      height={height}
      width={height * SILAN_WORDMARK_ASPECT}
      viewBox={SILAN_WORDMARK_VIEWBOX}
    >
      {SILAN_WORDMARK_PATHS.map((d) => (
        <ThemedPath key={d} d={d} colorClassName="foreground" fill="currentColor" />
      ))}
    </Svg>
  );
}

export function brandTitleOffset(): number {
  if (Platform.OS !== "ios") return 0;
  return Platform.isPad && !NATIVE_WORKSPACE_COLUMNS_SUPPORTED ? IPAD_HOME_TITLE_OFFSET : 0;
}

export function CompactBrandTitle(
  props: {
    readonly allowFontScaling?: boolean;
    readonly accessibilityLabel?: string;
    /** Fills the row and hides the stage badge when the full title does not fit. */
    readonly fit?: boolean;
  } = {},
) {
  const gt = useGT();
  const stageLabel = resolveMobileStageLabel(Constants.expoConfig?.extra?.appVariant);
  const titleOffset = brandTitleOffset();
  const { scale } = useAndroidControlSizing();
  const [availableWidth, setAvailableWidth] = useState<number | null>(null);
  // Measured only while the badge shows, so hiding it does not make it look like it fits.
  const [fullWidth, setFullWidth] = useState<number | null>(null);
  const showStage =
    !props.fit || availableWidth === null || fullWidth === null || fullWidth <= availableWidth;

  const title = (
    <View
      onLayout={
        props.fit && showStage ? (event) => setFullWidth(event.nativeEvent.layout.width) : undefined
      }
      aria-level={1}
      accessibilityLabel={props.accessibilityLabel ?? gt("Silan, Threads")}
      accessible
      role="heading"
      className="flex-row items-center gap-1.5"
      style={[
        { marginLeft: titleOffset },
        Platform.OS === "android" && { gap: 5.25 * scale },
        props.fit && { flexShrink: 0 },
      ]}
    >
      <SilanMobileWordmark height={Math.round(19 * scale)} />
      {showStage ? (
        <View
          className="rounded-full bg-subtle px-1.5 py-0.5"
          style={
            Platform.OS === "android"
              ? { paddingHorizontal: 5.25 * scale, paddingVertical: 1.75 * scale }
              : undefined
          }
        >
          <Text
            allowFontScaling={props.allowFontScaling}
            maxFontSizeMultiplier={BRAND_MAX_FONT_SCALE}
            className="font-t3-bold text-foreground-muted uppercase"
            style={{ fontSize: 9 * scale, letterSpacing: 0.9 * scale }}
          >
            {stageLabel}
          </Text>
        </View>
      ) : null}
    </View>
  );

  return props.fit ? (
    <View
      className="min-w-0 flex-1 flex-row items-center"
      onLayout={(event) => setAvailableWidth(event.nativeEvent.layout.width)}
    >
      {title}
    </View>
  ) : (
    title
  );
}
