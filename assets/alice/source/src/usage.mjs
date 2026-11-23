// A3: B/usage/clearspace.svg + B/usage/misuse.svg
import { B, C, read, write } from "./common.mjs";
import { word, lockSvg, solo } from "./typegen.mjs";

const QUARTER = read(`${B}/icon/alice-icon.svg`).match(/<path d="([^"]+)"/)[1];
const iconInner = (field, flower, extra = "") =>
  `<rect x="0" y="0" width="1024" height="1024" rx="225.28" fill="${field}"/>${extra}<path d="${QUARTER}" fill="${flower}"/>`;
const innerOf = (s) => s.replace(/^<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "");
const vbOf = (s) =>
  s
    .match(/viewBox="([^"]+)"/)[1]
    .split(/\s+/)
    .map(Number);
const n2 = (v) => +v.toFixed(2);
const padVb = (vb, p) => [vb[0] - p, vb[1] - p, vb[2] + 2 * p, vb[3] + 2 * p];

export function writeClearspace() {
  const capH = word({}).capH; // lockup word is fs=120 -> capH units in lockup viewBox
  const icon = 256,
    im = icon * 0.25; // 0.25x width clear space
  const ix = 150,
    iy = 110;
  const lock = lockSvg({});
  const [, , lw, lh] = vbOf(lock);
  const ls = 0.9;
  const lwpx = lw * ls,
    lhpx = lh * ls,
    lm = capH * ls; // clear space = cap height H
  const lx = 800 - lwpx / 2,
    ly = 110;
  const W = 1200,
    H = 540;
  const ym = ly + lhpx / 2; // lockup mid-height
  const gx0 = lx + lwpx + 5,
    gx1 = lx + lwpx + lm - 5; // H bracket inside the right clear-space gap
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<rect width="${W}" height="${H}" fill="${C.white}"/>
<g>
  <rect x="${ix - im}" y="${iy - im}" width="${icon + 2 * im}" height="${icon + 2 * im}" fill="none" stroke="${C.cobalt200}" stroke-width="2" stroke-dasharray="8 6"/>
  <text x="${ix - im + 10}" y="${iy - im + 26}" font-family="sans-serif" font-size="20" fill="${C.cobalt}">¼</text>
</g>
<svg x="${ix}" y="${iy}" width="${icon}" height="${icon}" viewBox="0 0 1024 1024">${iconInner(C.cobalt, C.white)}</svg>
<text x="${ix}" y="${iy + icon + im + 30}" font-family="sans-serif" font-size="14" fill="${C.mute}">图标 · 四周 = 图标宽度 × ¼</text>
<g>
  <rect x="${lx - lm}" y="${ly - lm}" width="${lwpx + 2 * lm}" height="${lhpx + 2 * lm}" fill="none" stroke="${C.cobalt200}" stroke-width="2" stroke-dasharray="8 6"/>
</g>
<g stroke="${C.cobalt200}" stroke-width="2">
  <line x1="${gx0}" y1="${ym}" x2="${gx1}" y2="${ym}"/>
  <line x1="${gx0}" y1="${ym - 6}" x2="${gx0}" y2="${ym + 6}"/>
  <line x1="${gx1}" y1="${ym - 6}" x2="${gx1}" y2="${ym + 6}"/>
</g>
<text x="${(gx0 + gx1) / 2}" y="${ym - 10}" text-anchor="middle" font-family="sans-serif" font-size="16" fill="${C.cobalt}">H</text>
<svg x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" width="${lwpx.toFixed(1)}" height="${lhpx.toFixed(1)}" viewBox="${vbOf(lock).join(" ")}" preserveAspectRatio="xMidYMid meet">${innerOf(lock)}</svg>
<text x="${lx.toFixed(1)}" y="${(ly + lhpx + lm + 30).toFixed(1)}" font-family="sans-serif" font-size="14" fill="${C.mute}">组合 · 四周 = 大写字母高度 H</text>
</svg>`;
  write(`${B}/usage/clearspace.svg`, svg);
}

const CELL_W = 300,
  CELL_H = 300,
  COLS = 4,
  ROWS = 3;
const CW = CELL_W * COLS,
  CH = CELL_H * ROWS;
const SLOT = { x: 20, y: 30, w: 228, h: 200 };

// demo fragment drawn in `vb` coords, letterboxed into the fixed slot
const slotSvg = (frag, vb) =>
  `<svg x="${SLOT.x}" y="${SLOT.y}" width="${SLOT.w}" height="${SLOT.h}" viewBox="${vb.map(n2).join(" ")}" preserveAspectRatio="xMidYMid meet">${frag}</svg>`;
// icon content in 1024 space fitted into a w×h box centred on origin
const iconDemo = (w, h, content, vb) => [
  `<g transform="translate(${-w / 2} ${-h / 2}) scale(${(w / 1024).toFixed(5)} ${(h / 1024).toFixed(5)})">${content}</g>`,
  vb ?? [-w / 2 - 4, -h / 2 - 4, w + 8, h + 8],
];
const iconRot = (s, deg) => {
  const a = (deg * Math.PI) / 180,
    e = (s / 2) * (Math.abs(Math.cos(a)) + Math.abs(Math.sin(a)));
  return [
    `<g transform="rotate(${deg})"><g transform="translate(${-s / 2} ${-s / 2}) scale(${(s / 1024).toFixed(5)})">${iconInner(C.cobalt, C.white)}</g></g>`,
    [-e - 3, -e - 3, 2 * e + 6, 2 * e + 6],
  ];
};
// wordmark with cap height s px centred at (cx,0); returns [frag, vb]
const wordDemo = (wd, s, cx = 0, inner = wd.inner, pad = 4) => {
  const k = s / wd.capH,
    w = wd.W * k,
    h = wd.H * k;
  return [
    `<g transform="translate(${n2(cx - (wd.x0 + wd.W / 2) * k)} ${n2(-(wd.top + wd.H / 2) * k)}) scale(${k.toFixed(4)})">${inner}</g>`,
    [cx - w / 2 - pad, -h / 2 - pad, w + 2 * pad, h + 2 * pad],
  ];
};

function cell(i, demo, caption) {
  const [frag, vb] = demo;
  return `<g id="m${i}" transform="translate(${(i % COLS) * CELL_W} ${Math.floor(i / COLS) * CELL_H})">
<rect x="8" y="8" width="${CELL_W - 16}" height="${CELL_H - 20}" rx="12" fill="${i % 2 ? C.mist : C.white}"/>
${slotSvg(frag, vb)}
<circle cx="${CELL_W - 32}" cy="38" r="14" fill="${C.brick600}"/>
<text x="${CELL_W - 32}" y="43" text-anchor="middle" font-family="sans-serif" font-size="15" fill="${C.white}">✗</text>
<text x="${CELL_W / 2}" y="${CELL_H - 18}" text-anchor="middle" font-family="sans-serif" font-size="14" fill="${C.ink}">${caption}</text>
</g>`;
}

export function writeMisuse() {
  const grad = `<defs><linearGradient id="alice-misuse-grad" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${C.cobalt}"/><stop offset="1" stop-color="${C.cobalt300}"/></linearGradient></defs>`;
  const wd4 = word({ fs: 72 }),
    paths4 = wd4.inner.match(/<g fill="[^"]*">([\s\S]*?)<\/g>/)[1];
  const wd7 = word({ fs: 72, v: "flower" }),
    k7 = 44 / wd7.capH,
    cx7 = 62;
  const wd8 = word({ fs: 72 }),
    cwx = wd8.x0 + wd8.W / 2,
    cwy = wd8.top + wd8.H / 2,
    k8 = 56 / wd8.capH,
    w8 = wd8.W * k8,
    h8 = wd8.H * k8,
    skew = Math.tan((14 * Math.PI) / 180) * h8;
  const badLock = lockSvg({ k: 2.3, g: 0.16 }),
    inkSolo = solo(word({ fs: 72, ink: C.cobalt }), C.ink);
  const D = [
    // 1 拉伸变形 — non-uniform scale
    iconDemo(178, 102, iconInner(C.cobalt, C.white)),
    // 2 旋转
    iconRot(150, 18),
    // 3 换颜色（赭色字标）
    wordDemo(word({ fs: 72, ink: C.ochre }), 62),
    // 4 加描边 — outlined letters
    wordDemo(wd4, 56, 0, `<g fill="none" stroke="${C.ink}" stroke-width="4">${paths4}</g>`, 8),
    // 5 加投影 — offset duplicate
    iconDemo(
      150,
      150,
      `<g transform="translate(72 86)" opacity="0.35">${iconInner("#B9B9B9", "#B9B9B9")}</g>${iconInner(C.cobalt, C.white)}`,
      [-79, -79, 170, 174],
    ),
    // 6 加渐变 — gradient field
    iconDemo(
      150,
      150,
      `<rect x="0" y="0" width="1024" height="1024" rx="225.28" fill="url(#alice-misuse-grad)"/><path d="${QUARTER}" fill="${C.white}"/>`,
    ),
    // 7 花出现两次 — icon + flower-i wordmark
    [
      `<g transform="translate(-62 0) scale(${(108 / 1024).toFixed(5)})"><g transform="translate(-512 -512)">${iconInner(C.cobalt, C.white)}</g></g>` +
        `<g transform="translate(${n2(cx7 - (wd7.x0 + wd7.W / 2) * k7)} ${n2(-(wd7.top + wd7.H / 2) * k7)}) scale(${k7.toFixed(4)})">${wd7.inner}</g>`,
      [-122, -58, 254, 116],
    ],
    // 8 斜体 — slanted wordmark
    [
      `<g transform="translate(${n2(-(wd8.x0 + wd8.W / 2) * k8)} ${n2(-(wd8.top + wd8.H / 2) * k8)}) scale(${k8.toFixed(4)})"><g transform="translate(${n2(cwx)} ${n2(cwy)}) skewX(-14) translate(${n2(-cwx)} ${n2(-cwy)})">${wd8.inner}</g></g>`,
      [-(w8 + skew) / 2 - 6, -h8 / 2 - 6, w8 + skew + 12, h8 + 12],
    ],
    // 9 全小写 silan
    wordDemo(word({ text: "silan", fs: 72 }), 56),
    // 10 改变图标和字的比例或位置 — wrong lockup proportions
    [innerOf(badLock), padVb(vbOf(badLock), 10)],
    // 11 墨底上用钴蓝字（2.72:1）
    [innerOf(inkSolo), padVb(vbOf(inkSolo), 4)],
    // 12 把四分之一花挪出角落
    iconDemo(
      150,
      150,
      `<rect x="0" y="0" width="1024" height="1024" rx="225.28" fill="${C.cobalt}"/><g transform="translate(-220 -220)"><path d="${QUARTER}" fill="${C.white}"/></g>`,
    ),
  ];
  const captions = [
    "拉伸变形",
    "旋转",
    "换颜色（例如赭色字标）",
    "加描边",
    "加投影或发光",
    "加渐变",
    "花出现两次（图标+花 i）",
    "斜体",
    "全小写 silan",
    "改变图标和字的比例或位置",
    "墨底上用钴蓝字（2.72:1）",
    "把四分之一花挪出角落",
  ];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${CW}" height="${CH}" viewBox="0 0 ${CW} ${CH}">
${grad}
${D.map((d, i) => cell(i, d, captions[i])).join("\n")}
</svg>`;
  write(`${B}/usage/misuse.svg`, svg);
}

export function writeUsage() {
  writeClearspace();
  writeMisuse();
}
