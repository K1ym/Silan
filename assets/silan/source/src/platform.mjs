// A2: channel icons + platform exports -> B/icon/channels/*, B/icon/{-ink,-mist}, B/icon/png/*,
//     B/platform/<ch>/* (ios/universal/macos/windows.ico/web/android/app-icon.icon), dmg backgrounds
import fs from "fs";
import os from "os";
import path from "path";
import {
  B,
  C,
  CHANNELS,
  read,
  write,
  pathOf,
  grid1024,
  construction1024,
  devBorder,
  flowerTransform,
} from "./common.mjs";
import { renderPng, alphaStats, closeRaster } from "./render.mjs";

const SIZES = [
  ["", "silan-icon.svg"],
  ["-64", "silan-icon-64.svg"],
  ["-small", "silan-icon-small.svg"],
  ["-16", "silan-icon-16.svg"],
];
const masters = Object.fromEntries(
  SIZES.map(([suf, f]) => [suf, { d: pathOf(read(`${B}/icon/${f}`)) }]),
);

const open = () =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">`;
const rectRounded = (fill) =>
  `<rect x="0" y="0" width="1024" height="1024" rx="225.28" fill="${fill}"/>`;
const rectFull = (fill) => `<rect x="0" y="0" width="1024" height="1024" fill="${fill}"/>`;
// dev under-flower blueprint: grid + the two construction lines (1024 space)
const devUnder = () => grid1024() + construction1024();
// border width in 1024 units per size suffix — ~1px when rendered at display size
const DEV_BORDER = { "": 6, "-64": 10, "-small": 16, "-16": 24 };
const clipG = (id, inner) =>
  `<defs><clipPath id="${id}"><rect width="1024" height="1024" rx="225.28"/></clipPath></defs><g clip-path="url(#${id})">${inner}</g>`;

function channelIcon(ch, suf, { fullbleed = false } = {}) {
  const { field, flower } = CHANNELS[ch],
    { d } = masters[suf];
  const large = suf === "";
  const parts = [open(), fullbleed ? rectFull(field) : rectRounded(field)];
  if (ch === "dev") {
    if (fullbleed) parts.push(devUnder());
    else if (large) parts.push(devBorder(DEV_BORDER[""]), clipG("c", devUnder()));
    else parts.push(devBorder(DEV_BORDER[suf])); // tuned sizes: border only
  }
  parts.push(`<path d="${d}" fill="${flower}"/></svg>`);
  return parts.join("");
}

function writeChannels() {
  const n = [];
  for (const ch of Object.keys(CHANNELS)) {
    fs.mkdirSync(`${B}/icon/channels/${ch}`, { recursive: true });
    for (const [suf, f] of SIZES) {
      const dst = `${B}/icon/channels/${ch}/silan-icon${suf}.svg`;
      if (ch === "prod") fs.copyFileSync(`${B}/icon/${f}`, dst);
      else write(dst, channelIcon(ch, suf));
      n.push(path.relative(B, dst));
    }
    write(
      `${B}/icon/channels/${ch}/silan-icon-fullbleed.svg`,
      channelIcon(ch, "", { fullbleed: true }),
    );
    n.push(path.relative(B, `${B}/icon/channels/${ch}/silan-icon-fullbleed.svg`));
  }
  return n;
}

function writeVariants() {
  write(
    `${B}/icon/silan-icon-ink.svg`,
    `${open()}${rectRounded(C.ink)}<path d="${masters[""].d}" fill="${C.cobalt}"/></svg>`,
  );
  // mist: mist field + thick hair border + cobalt flower (matches the approved variant)
  write(
    `${B}/icon/silan-icon-mist.svg`,
    `${open()}${rectRounded(C.mist)}<rect x="5.12" y="5.12" width="1013.76" height="1013.76" rx="225.28" fill="none" stroke="${C.hair}" stroke-width="10.24"/><path d="${masters[""].d}" fill="${C.cobalt}"/></svg>`,
  );
}

export function icoEncode(entries) {
  // entries: [{w,h,buf}]
  const head = Buffer.alloc(6 + entries.length * 16);
  head.writeUInt16LE(0, 0);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(entries.length, 4);
  let off = head.length;
  entries.forEach((e, i) => {
    const o = 6 + i * 16;
    head[o] = e.w >= 256 ? 0 : e.w;
    head[o + 1] = e.h >= 256 ? 0 : e.h;
    head.writeUInt16LE(1, o + 4);
    head.writeUInt16LE(32, o + 6);
    head.writeUInt32LE(e.buf.length, o + 8);
    head.writeUInt32LE(off, o + 12);
    off += e.buf.length;
  });
  return Buffer.concat([head, ...entries.map((e) => e.buf)]);
}

const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const gam = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
const hex2rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
export function srgbToP3(hex) {
  const [r, g, b] = hex2rgb(hex).map(lin);
  const X = 0.4124564 * r + 0.3575761 * g + 0.1804375 * b;
  const Y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
  const Z = 0.0193339 * r + 0.119192 * g + 0.9503041 * b;
  const R = 2.4934969 * X - 0.9313836 * Y - 0.4027108 * Z;
  const G = -0.8294889 * X + 1.762664 * Y + 0.0236247 * Z;
  const Bv = 0.0358458 * X - 0.0761724 * Y + 0.957014 * Z;
  const snap = (v) => {
    const g = Math.min(1, Math.max(0, gam(v)));
    return Math.abs(g - 1) < 5e-4 || Math.abs(g) < 5e-4 ? Math.round(g) : +g.toFixed(5);
  };
  return [R, G, Bv]
    .map(snap)
    .map((v) => v.toFixed(5))
    .join(",");
}

function macosSvg(ch) {
  const { field, flower } = CHANNELS[ch];
  const decor = ch === "dev" ? devUnder() : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
<defs><clipPath id="body"><rect x="100" y="100" width="824" height="824" rx="185"/></clipPath>
<filter id="sh" x="-30%" y="-30%" width="160%" height="170%"><feDropShadow dx="0" dy="10" stdDeviation="8" flood-color="#000000" flood-opacity="0.3"/></filter></defs>
<g filter="url(#sh)"><rect x="100" y="100" width="824" height="824" rx="185" fill="${field}"/></g>
<g clip-path="url(#body)">${ch === "dev" ? `<rect x="103" y="103" width="818" height="818" rx="182" fill="none" stroke="${C.hair}" stroke-width="6"/>` : ""}<g transform="translate(100 100) scale(${(824 / 1024).toFixed(7)})">${decor}<path d="${masters[""].d}" fill="${flower}"/></g></g></svg>`;
}

const FL = pathOf(read(`${B}/symbol/silan-flower.svg`));
const flowerWhole = (canvas, diameter, color) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${canvas}" height="${canvas}" viewBox="0 0 ${canvas} ${canvas}"><g transform="${flowerTransform(canvas, diameter)}"><path d="${FL}" fill="${color}"/></g></svg>`;
const grid432 = () => {
  const p = 27,
    s = 0.84375,
    out = [];
  for (let i = p; i < 432; i += p)
    out.push(`<path d="M${i} 0V432M0 ${i}H432" stroke="${C.cobalt100}" stroke-width="${s}"/>`);
  return out.join("");
};
const androidBg = (ch) => {
  const { field } = CHANNELS[ch];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="432" height="432" viewBox="0 0 432 432"><rect width="432" height="432" fill="${field}"/>${ch === "dev" ? grid432() : ""}</svg>`;
};
const splash = (ch) => {
  const { field, flower } = CHANNELS[ch];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1152" height="1152" viewBox="0 0 1152 1152"><rect width="1152" height="1152" fill="${field}"/><g transform="${flowerTransform(1152, 384)}"><path d="${FL}" fill="${flower}"/></g></svg>`;
};

function iconProject(ch) {
  const { field, flower } = CHANNELS[ch],
    dir = `${B}/platform/${ch}/app-icon.icon`;
  const layers = [
    {
      "image-name": "flower.svg",
      name: "Flower",
      position: { scale: 1, "translation-in-points": [0, 0] },
    },
  ];
  if (ch === "dev")
    layers.push({
      "image-name": "grid.svg",
      name: "Grid",
      position: { scale: 1, "translation-in-points": [0, 0] },
    });
  const json = {
    fill: { solid: `display-p3:${srgbToP3(field)},1.00000` },
    groups: [
      {
        layers,
        shadow: { kind: "neutral", opacity: 0.5 },
        translucency: { enabled: true, value: 0.5 },
      },
    ],
    "supported-platforms": { circles: ["watchOS"], squares: "shared" },
  };
  write(`${dir}/icon.json`, JSON.stringify(json, null, 2) + "\n");
  write(
    `${dir}/Assets/flower.svg`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024"><path d="${masters[""].d}" fill="${flower}"/></svg>`,
  );
  if (ch === "dev")
    write(
      `${dir}/Assets/grid.svg`,
      `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">${devUnder()}</svg>`,
    );
}

const chSvg = (ch, name) => read(`${B}/icon/channels/${ch}/${name}`);

const problems = [];
function checkAlpha(r, name, expectOpaque) {
  const a = alphaStats(r.rgba);
  if (expectOpaque && a.transparent)
    problems.push(`${name}: opaque file has ${a.transparent} transparent px`);
  if (!expectOpaque && !a.transparent) problems.push(`${name}: expected transparency, none found`);
}

async function platformChannel(ch) {
  const dir = `${B}/platform/${ch}`;
  const rounded = chSvg(ch, "silan-icon.svg"),
    full = chSvg(ch, "silan-icon-fullbleed.svg");
  const tuned = (suf) => chSvg(ch, `silan-icon${suf}.svg`);
  const out = [];
  const put = async (name, svg, w, h, opaque) => {
    const r = await renderPng(svg, w, h, opaque);
    checkAlpha(r, `${ch}/${name}`, opaque);
    write(`${dir}/${name}`, r.buf);
    out.push(`${ch}/${name} ${r.w}x${r.h}${opaque ? " opaque" : " rgba"}`);
    return r;
  };
  await put("ios-1024.png", full, 1024, 1024, true);
  await put("universal-1024.png", rounded, 1024, 1024, false);
  await put("macos-1024.png", macosSvg(ch), 1024, 1024, false);
  // ICOs: windows 16..256, favicon 16/32/48 — tiny sizes use tuned SVGs
  const winMap = [
    [16, "-16"],
    [24, "-small"],
    [32, "-small"],
    [48, "-64"],
    [64, "-64"],
    [128, ""],
    [256, ""],
  ];
  const winEntries = [];
  for (const [px, suf] of winMap) {
    const r = await renderPng(tuned(suf), px, px);
    checkAlpha(r, `${ch}/windows.ico@${px}`, false);
    winEntries.push({ w: px, h: px, buf: r.buf });
  }
  write(`${dir}/windows.ico`, icoEncode(winEntries));
  out.push(`${ch}/windows.ico 7 entries`);
  const favEntries = [];
  for (const [px, suf] of [
    [16, "-16"],
    [32, "-small"],
    [48, "-64"],
  ]) {
    const r = await renderPng(tuned(suf), px, px);
    checkAlpha(r, `${ch}/web-favicon.ico@${px}`, false);
    favEntries.push({ w: px, h: px, buf: r.buf });
  }
  write(`${dir}/web-favicon.ico`, icoEncode(favEntries));
  out.push(`${ch}/web-favicon.ico 3 entries`);
  await put("web-favicon-16x16.png", tuned("-16"), 16, 16, false);
  await put("web-favicon-32x32.png", tuned("-small"), 32, 32, false);
  await put("web-apple-touch-180.png", full, 180, 180, true);
  await put("web-icon-192x192.png", rounded, 192, 192, false);
  await put("web-icon-512x512.png", rounded, 512, 512, false);
  // android: whole centred flower (circle/squircle masks would crop the corner motif)
  await put(
    "android-icon-foreground.png",
    flowerWhole(432, 216, CHANNELS[ch].flower),
    432,
    432,
    false,
  );
  await put("android-icon-background.png", androidBg(ch), 432, 432, true);
  await put("android-icon-mark.png", flowerWhole(432, 216, C.white), 432, 432, false);
  await put("android-notification-icon.png", flowerWhole(96, 72, C.white), 96, 96, false);
  await put("android-splash-icon.png", splash(ch), 1152, 1152, true);
  iconProject(ch);
  return out;
}

const dmgFlower = (color) => {
  const s = 234.5; // ~230px radius from centre to petal tip
  return `<g clip-path="url(#cv)"><g transform="translate(640 ${(432 + 0.04 * s).toFixed(2)}) scale(${s})"><path d="${FL}" fill="${color}"/></g></g>`;
};
function dmgSvg(ch) {
  const ink = ch === "nightly";
  const bg = ink ? C.ink : C.white,
    fl = ink ? "#12284B" : C.cobalt50,
    ar = ink ? C.cobalt300 : C.cobalt200;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="864" viewBox="0 0 640 432">
<defs><clipPath id="cv"><rect width="640" height="432"/></clipPath></defs>
<rect width="640" height="432" fill="${bg}"/>${dmgFlower(fl)}<path d="M250 214H368M354 205L370 214L354 223" stroke="${ar}" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

async function iconPngs() {
  const map = [
    ["silan-icon.svg", [1024, 512, 256, 180, 128]],
    ["silan-icon-64.svg", [64, 48]],
    ["silan-icon-small.svg", [32]],
    ["silan-icon-16.svg", [16]],
  ];
  const out = [];
  for (const [f, sizes] of map) {
    const svg = read(`${B}/icon/${f}`);
    for (const px of sizes) {
      const r = await renderPng(svg, px, px, false);
      write(`${B}/icon/png/silan-icon-${px}.png`, r.buf);
      out.push(`icon/png/silan-icon-${px}.png ${r.w}x${r.h}`);
    }
  }
  return out;
}

export async function buildPlatform() {
  const log = [];
  log.push(...writeChannels());
  writeVariants();
  log.push("icon/silan-icon-ink.svg", "icon/silan-icon-mist.svg");
  log.push(...(await iconPngs()));
  for (const ch of Object.keys(CHANNELS)) log.push(...(await platformChannel(ch)));
  if (problems.length) console.log("ALPHA PROBLEMS:\n" + problems.join("\n"));
  // dmg svg + preview pngs
  for (const [ch, name] of [
    ["prod", "latest"],
    ["nightly", "nightly"],
  ]) {
    const svg = dmgSvg(ch);
    write(`${B}/platform/dmg-background-${name}.svg`, svg);
    for (const [tag, w, h] of [
      ["1x", 640, 432],
      ["2x", 1280, 864],
    ]) {
      const r = await renderPng(svg, w, h, true);
      const dir = path.join(os.tmpdir(), "silan-brand-review");
      fs.mkdirSync(dir, { recursive: true });
      write(`${dir}/dmg-${name}-${tag}.png`, r.buf);
    }
    log.push(`platform/dmg-background-${name}.svg + review pngs`);
  }
  await closeRaster();
  return log;
}
