// Desktop system tray & macOS menu bar template icons -> B/tray/*
// - macOS Template icons: pure #000000 + alpha (*Template.png 18x18, *Template@2x.png 36x36)
// - Cross-platform status tray icons (Windows .ico + Linux/Windows 16/24/32 RGBA PNGs)
import { B, C, FL_SM, flowerTransform, write } from "./common.mjs";
import { icoEncode } from "./platform.mjs";

// macOS menu bar template (18pt canvas; whole small-tuned forget-me-not centred, pure #000000)
const macTemplateSvg = (attention = false) => {
  const maskDef = attention
    ? `<defs><mask id="m" maskUnits="userSpaceOnUse"><rect width="18" height="18" fill="#fff"/><circle cx="14.2" cy="3.8" r="3.5" fill="#000"/></mask></defs>`
    : "";
  const flower = `<g transform="${flowerTransform(18, 14.4)}"><path d="${FL_SM}" fill="#000000"/></g>`;
  const body = attention ? `<g mask="url(#m)">${flower}</g>` : flower;
  const dot = attention ? `<circle cx="14.2" cy="3.8" r="2.1" fill="#000000"/>` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 18 18">${maskDef}${body}${dot}</svg>`;
};

// Cross-platform color tray icon (32x32 master viewBox, whole flower on Cobalt squircle or badged)
const statusTraySvg = (state) => {
  const badgeColor = state === "waiting" ? C.ochre : state === "error" ? C.brick600 : null;
  const misreg =
    state === "working"
      ? `<g transform="translate(17.1 17.65) scale(${(20 / 1.9617).toFixed(4)})"><path d="${FL_SM}" fill="${C.ochre}"/></g>`
      : "";
  const maskDef = badgeColor
    ? `<defs><mask id="tm" maskUnits="userSpaceOnUse"><rect width="32" height="32" fill="#fff"/><circle cx="25.5" cy="6.5" r="6.2" fill="#000"/></mask></defs>`
    : "";
  const badge = badgeColor ? `<circle cx="25.5" cy="6.5" r="4.4" fill="${badgeColor}"/>` : "";
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">` +
    maskDef +
    `<g${badgeColor ? ` mask="url(#tm)"` : ""}>` +
    `<rect x="2" y="2" width="28" height="28" rx="6.5" fill="${C.cobalt}"/>` +
    misreg +
    `<g transform="${flowerTransform(32, 20)}"><path d="${FL_SM}" fill="${C.white}"/></g>` +
    `</g>${badge}</svg>`
  );
};

export async function writeTray(renderPng) {
  let count = 0;

  // 1. macOS MenuBar Template icons (pure black + alpha)
  for (const [name, att] of [
    ["macos-trayTemplate", false],
    ["macos-tray-attentionTemplate", true],
  ]) {
    const svg = macTemplateSvg(att);
    write(`${B}/tray/${name}.svg`, svg);
    const p1 = await renderPng(svg, 18, 18, false);
    const p2 = await renderPng(svg, 36, 36, false);
    write(`${B}/tray/${name}.png`, p1.buf);
    write(`${B}/tray/${name}@2x.png`, p2.buf);
    count += 3;
  }

  // 2. Cross-platform status tray icons (SVG + 16/24/32 PNG + Windows .ico)
  for (const state of ["idle", "working", "waiting", "error"]) {
    const svg = statusTraySvg(state);
    write(`${B}/tray/tray-${state}.svg`, svg);
    const icoEntries = [];
    for (const px of [16, 24, 32]) {
      const r = await renderPng(svg, px, px, false);
      write(`${B}/tray/png/tray-${state}-${px}.png`, r.buf);
      icoEntries.push({ w: px, h: px, buf: r.buf });
      count++;
    }
    write(`${B}/tray/tray-${state}.ico`, icoEncode(icoEntries));
    count += 2;
  }

  return count;
}
