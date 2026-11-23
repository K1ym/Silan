// shared paths, colours and helpers for the Silan brand generator
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

export const SRC = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const B = path.dirname(SRC); // assets/silan
export const read = (p) => fs.readFileSync(p, "utf8");
export const write = (p, s) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, s);
};
export const pathOf = (svg) => svg.match(/<path d="([^"]+)"/)[1];
// hand-authored flower geometry (symbol/*.svg stay inputs, never regenerated)
export const FL = pathOf(read(`${B}/symbol/silan-flower.svg`));
export const FL_SM = pathOf(read(`${B}/symbol/silan-flower-small.svg`));
export const QUARTER = pathOf(read(`${B}/symbol/silan-quarter.svg`));
export const FLOWER_VB = "-0.9808 -0.9954 1.9617 1.9108";
// quarter flower with its centre on (cx,cy), scale r; flipY mirrors for top corners
export const quarterAt = (cx, cy, r, fill, flipY = false) =>
  `<g transform="translate(${cx} ${cy}) scale(${r}${flipY ? ` ${-r}` : ""})"><path d="${QUARTER}" fill="${fill}"/></g>`;

export const C = {
  cobalt: "#2F5FA8",
  cobalt50: "#F0F6FF",
  cobalt100: "#DEEBFE",
  cobalt200: "#BDD6FC",
  cobalt300: "#95B9F1",
  cobalt900: "#12284B",
  white: "#FFFFFF",
  mist: "#F7F7F7",
  ink: "#1B1B1B",
  mute: "#5B5B5B",
  hair: "#CACACA",
  ochre: "#C8963E",
  brick600: "#AB4235",
};

// channel = { field, flower } ; dev adds blueprint decor on large icons
export const CHANNELS = {
  prod: { field: C.cobalt, flower: C.white },
  nightly: { field: C.ink, flower: C.cobalt300 },
  dev: { field: C.white, flower: C.cobalt },
};

// quarter-flower centre on the 1024 canvas (states/build.mjs: c = .86*1024)
export const FC = 0.86 * 1024;

// blueprint grid: cobalt-100 lines every 64 units, stroke 2 (1024 space)
export const grid1024 = () => {
  const lines = [];
  for (let i = 64; i < 1024; i += 64)
    lines.push(`<path d="M${i} 0V1024M0 ${i}H1024" stroke="${C.cobalt100}" stroke-width="2"/>`);
  return lines.join("");
};
// construction lines: the two cut lines extended through the flower centre, cobalt-200 stroke 3
export const construction1024 = () =>
  `<path d="M${FC} 0V1024M0 ${FC}H1024" stroke="${C.cobalt200}" stroke-width="3"/>`;
// dev hairline border in 1024 space; w chosen so it stays ~1px at each size's display px
export const devBorder = (w) =>
  `<rect x="${w / 2}" y="${w / 2}" width="${1024 - w}" height="${1024 - w}" rx="${225.28 - w / 2}" fill="none" stroke="${C.hair}" stroke-width="${w}"/>`;

// whole-flower placement: bbox ~1.9617 wide centred near (0,-0.04); diameter px -> transform
export const flowerTransform = (canvas, diameter) => {
  const s = diameter / 1.9617;
  return `translate(${canvas / 2} ${(canvas / 2 + 0.04 * s).toFixed(2)}) scale(${s.toFixed(4)})`;
};
