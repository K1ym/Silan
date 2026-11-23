// supporting graphics: natural / mono / line flowers, seamless pattern tile, corner quarter
import { B, C, FL, FL_SM, FLOWER_VB, quarterAt, write } from "./common.mjs";

// natural flower colours (colour spec section 03): petal / heart / eye
const NAT = { petal: "#6F8FE6", heart: "#F2D46A", eye: "#FFFAF0" };
// flowerR = 1.9617/2 → heart .16R ≈ .157, eye .07R ≈ .069, centre hole r = .2
const HEART_R = 0.157,
  EYE_R = 0.069;

export function writeGraphics() {
  // 01 flower-natural: full-colour flower for illustration/posters only
  write(
    `${B}/graphics/flower-natural.svg`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="${FLOWER_VB}">` +
      `<path d="${FL}" fill="${NAT.petal}"/>` +
      `<circle cx="0" cy="0" r="${HEART_R}" fill="${NAT.heart}"/>` +
      `<circle cx="0" cy="0" r="${EYE_R}" fill="${NAT.eye}"/>` +
      `</svg>`,
  );

  // 02 flower-mono: the single-colour print flower (same form as symbol/silan-flower.svg)
  write(
    `${B}/graphics/flower-mono.svg`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="${FLOWER_VB}">` +
      `<path d="${FL}" fill="${C.cobalt}" fill-rule="evenodd"/>` +
      `</svg>`,
  );

  // 03 flower-line: outline only; ~2px stroke at 120px display (120/1.9617 ≈ 61.2×)
  const sw = +(2 / (120 / 1.9617)).toFixed(4); // ≈ .0327
  write(
    `${B}/graphics/flower-line.svg`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="${FLOWER_VB}">` +
      `<path d="${FL}" fill="none" stroke="${C.cobalt}" stroke-width="${sw}"/>` +
      `</svg>`,
  );

  // 04 pattern-flowers: seamless 240×240 tile — 28px mono flowers cobalt-100,
  // offset rows (half-step every other row), 4px cobalt-100 dots between.
  // flowers on a 60px grid; odd rows shifted +30 → the +240 position is the tile
  // boundary, drawn at both x=0 and x=240 so the bloom wraps the seam.
  const FS = 28 / 1.9617; // flower scale for 28px diameter
  const flowers = [];
  for (const y of [30, 90, 150, 210]) {
    const odd = y % 120 !== 30; // rows 90,210 offset
    const xs = odd ? [60, 120, 180, 0, 240] : [30, 90, 150, 210];
    for (const x of xs)
      flowers.push(
        `<g transform="translate(${x} ${y}) scale(${FS.toFixed(4)})"><path d="${FL_SM}" fill="${C.cobalt100}"/></g>`,
      );
  }
  const dots = [];
  for (const y of [60, 120, 180])
    for (const x of [60, 120, 180])
      dots.push(`<circle cx="${x}" cy="${y}" r="2" fill="${C.cobalt100}"/>`);
  write(
    `${B}/graphics/pattern-flowers.svg`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240" viewBox="0 0 240 240">` +
      `<rect width="240" height="240" fill="${C.white}"/>` +
      flowers.join("") +
      dots.join("") +
      `</svg>`,
  );

  // 05 corner-quarter: template canvas, quarter flower centred on the bottom-right
  // corner, radius = 0.42 × short side (800) = 336, cobalt-50
  write(
    `${B}/graphics/corner-quarter.svg`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800" viewBox="0 0 1200 800">` +
      `<rect width="1200" height="800" fill="${C.white}"/>` +
      quarterAt(1200, 800, 0.42 * 800, C.cobalt50) +
      `</svg>`,
  );

  return 5;
}
