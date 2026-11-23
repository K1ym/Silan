// port of /tmp/alice-brand/outfit/build.mjs word()/lockup()/solo/lockSvg + masters export
// writes B/wordmark/*.svg and B/lockup/*.svg ; colours = 纯白 system
import fs from "fs";
import { createRequire } from "module";
import { B, C, read, write } from "./common.mjs";

const opentype = createRequire(import.meta.url)("opentype.js");
const ab = (b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
const font = (w) =>
  opentype.parse(ab(fs.readFileSync(new URL(`../fonts/outfit${w}.ttf`, import.meta.url))));
const FONT = { 400: font(400), 500: font(500) };
const FL = read(`${B}/symbol/silan-flower.svg`).match(/<path d="([^"]+)"/)[1];
const ICON = read(`${B}/icon/silan-icon.svg`).match(/<path d="([^"]+)"/)[1];
const INK = C.ink,
  COBALT = C.cobalt,
  WHITE = C.white,
  OCHRE = C.ochre;

const gpath = (f, g, x, y, size) => {
  const s = size / f.unitsPerEm,
    p = new opentype.Path();
  p.commands = g.path.commands.map((c) => {
    const o = { type: c.type };
    for (const [kx, ky] of [
      ["x", "y"],
      ["x1", "y1"],
      ["x2", "y2"],
    ])
      if (c[kx] !== undefined) {
        o[kx] = x + c[kx] * s;
        o[ky] = y - c[ky] * s;
      }
    return o;
  });
  return p;
};
const pd = (p) =>
  p.commands
    .map((c) => {
      const n = (v) => (+v).toFixed(2);
      if (c.type === "M" || c.type === "L") return c.type + n(c.x) + " " + n(c.y);
      if (c.type === "Q") return `Q${n(c.x1)} ${n(c.y1)} ${n(c.x)} ${n(c.y)}`;
      if (c.type === "C") return `C${n(c.x1)} ${n(c.y1)} ${n(c.x2)} ${n(c.y2)} ${n(c.x)} ${n(c.y)}`;
      return "Z";
    })
    .join("");
function tittle(f, fs) {
  const p = gpath(f, f.charToGlyph("i"), 0, 0, fs),
    contours = [];
  let cur = [];
  for (const c of p.commands) {
    if (c.type === "M" && cur.length) {
      contours.push(cur);
      cur = [];
    }
    cur.push(c);
  }
  if (cur.length) contours.push(cur);
  const bb = contours.map((cs) => {
    const q = new opentype.Path();
    q.commands = cs;
    return q.getBoundingBox();
  });
  const dot = bb.reduce((a, b) => (b.y1 < a.y1 ? b : a)),
    stem = bb.reduce((a, b) => (b.y2 > a.y2 ? b : a));
  return {
    cx: (dot.x1 + dot.x2) / 2,
    cy: (dot.y1 + dot.y2) / 2,
    r: (dot.x2 - dot.x1) / 2,
    stemTop: stem.y1,
    stemCx: (stem.x1 + stem.x2) / 2,
    stemW: stem.x2 - stem.x1,
  };
}
const flowerAt = (cx, cy, R, col, extra = "") =>
  `<g transform="translate(${cx} ${cy}) scale(${R})">${extra}<path d="${FL}" fill="${col}"/></g>`;
export function word({
  text = "Silan",
  w = 400,
  fs = 120,
  ls = 0,
  v = "plain",
  ink = INK,
  fl = COBALT,
} = {}) {
  const f = FONT[w],
    t = tittle(f, fs);
  const ii = v === "plain" ? -1 : [...text].findIndex((c) => c === "i");
  const str = ii >= 0 ? text.slice(0, ii) + "\u0131" + text.slice(ii + 1) : text;
  const pos = [];
  f.forEachGlyph(str, 0, 0, fs, { kerning: true }, (g, x) => pos.push({ g, x }));
  for (const p of pos) {
    if (p.g.index === 0) throw new Error(`missing Outfit ${w} glyph in "${str}"`);
  }
  const X = (i) => pos[i].x + i * ls * fs;
  const ds = pos.map((p, i) => pd(gpath(f, p.g, X(i), 0, fs)));
  const last = pos.length - 1,
    adv = X(last) + (pos[last].g.advanceWidth * fs) / f.unitsPerEm;
  const capH = ((f.tables.os2.sCapHeight || 700) * fs) / f.unitsPerEm,
    asc = (f.ascender * fs) / f.unitsPerEm,
    desc = (-f.descender * fs) / f.unitsPerEm;
  let extra = "",
    right = adv,
    top = -asc * 0.95;
  if (ii >= 0) {
    const ix = X(ii),
      dcx = ix + t.cx,
      dcy = t.cy,
      dr = t.r;
    if (v === "flower") extra = flowerAt(dcx, dcy, dr * 1.6, fl);
    if (v === "spin")
      extra = flowerAt(
        dcx,
        dcy,
        dr * 1.6,
        fl,
        `<animateTransform attributeName="transform" type="rotate" values="0;72" dur="3s" repeatCount="indefinite" additive="sum"/>`,
      );
    if (v === "ochre") extra = `<circle cx="${dcx}" cy="${dcy}" r="${dr}" fill="${OCHRE}"/>`;
    if (v === "cobalt") extra = `<circle cx="${dcx}" cy="${dcy}" r="${dr}" fill="${fl}"/>`;
    if (v === "misreg")
      extra = `<circle cx="${dcx + dr * 0.3}" cy="${dcy + dr * 0.3}" r="${dr}" fill="${OCHRE}"/><circle cx="${dcx}" cy="${dcy}" r="${dr}" fill="${fl}"/>`;
    if (v === "quarter") {
      const R = dr * 2.3,
        cx = dcx + R * 0.42,
        cy = dcy + R * 0.42;
      extra = `<clipPath id="silan-q-${v}"><rect x="${cx - R * 1.1}" y="${cy - R * 1.1}" width="${R * 1.1}" height="${R * 1.1}"/></clipPath><g clip-path="url(#silan-q-${v})">${flowerAt(cx, cy, R, fl)}</g>`;
    }
    if (v === "stem") {
      const fy = -capH * 1.02,
        sw = t.stemW;
      top = fy - dr * 2.2;
      extra =
        `<rect x="${ix + t.stemCx - sw / 2}" y="${fy}" width="${sw}" height="${t.stemTop - fy + 1}" fill="${ink}"/>` +
        flowerAt(ix + t.stemCx, fy, dr * 1.9, fl);
    }
    if (v === "corner") {
      const R = fs * 0.24;
      right = adv + fs * 0.08 + R;
      extra = `<clipPath id="silan-q-${v}"><rect x="${adv + fs * 0.08}" y="${-R}" width="${R}" height="${R}"/></clipPath><g clip-path="url(#silan-q-${v})">${flowerAt(adv + fs * 0.08 + R, 0, R, fl)}</g>`;
    }
  }
  const W = right + fs * 0.02,
    H = desc * 0.5 - top;
  return {
    capH,
    below: desc * 0.5,
    inner: `<g fill="${ink}">${ds.map((d) => `<path d="${d}"/>`).join("")}</g>${extra}`,
    x0: -fs * 0.01,
    top,
    W,
    H,
    svg: (sc = 1) =>
      `<svg width="${(W * sc).toFixed(1)}" height="${(H * sc).toFixed(1)}" viewBox="${-fs * 0.01} ${top} ${W} ${H}"><g fill="${ink}">${ds.map((d) => `<path d="${d}"/>`).join("")}</g>${extra}</svg>`,
  };
}
const n2 = (v) => +v.toFixed(2);
const box = (x, y, w, h, bg, pad) => {
  const P = bg ? pad : 0,
    X = n2(x - P),
    Y = n2(y - P),
    Wd = n2(w + 2 * P),
    Hd = n2(h + 2 * P);
  return {
    vb: `${X} ${Y} ${Wd} ${Hd}`,
    rect: bg ? `<rect x="${X}" y="${Y}" width="${Wd}" height="${Hd}" fill="${bg}"/>` : "",
  };
};
export const solo = (wd, bg) => {
  const b = box(wd.x0, wd.top, wd.W, wd.H, bg, wd.capH * 0.6);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${b.vb}">${b.rect}${wd.inner}</svg>`;
};
export function lockSvg(o, iconBg = COBALT, iconFg = WHITE, bg) {
  const wd = word(o),
    ih = wd.capH * (o.k ?? 1.35),
    gap = ih * (o.g ?? 0.32),
    dx = ih + gap - wd.x0;
  const top = Math.min(-ih, wd.top),
    W = dx + wd.x0 + wd.W,
    H = wd.below - top;
  const b = box(0, top, W, H, bg, ih * 0.5);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${b.vb}">${b.rect}<g transform="translate(0 ${n2(-ih)}) scale(${n2((ih / 1024) * 1e4) / 1e4})"><rect width="1024" height="1024" rx="225.28" fill="${iconBg}"/><path d="${ICON}" fill="${iconFg}"/></g><g transform="translate(${n2(dx)} 0)">${wd.inner}</g></svg>`;
}
const CAPS = { text: "SILAN", w: 500, ls: 0.12 };

export function writeMasters() {
  const masters = {
    "silan-wordmark": solo(word({})),
    "silan-wordmark-flower": solo(word({ v: "flower" })),
    "silan-wordmark-quarter": solo(word({ v: "quarter" })),
    "silan-wordmark-working": solo(word({ v: "spin" })),
    "silan-wordmark-caps": solo(word(CAPS)),
    "silan-wordmark-flower-on-cobalt": solo(word({ v: "flower", ink: WHITE, fl: WHITE }), COBALT),
    "silan-wordmark-quarter-on-cobalt": solo(word({ v: "quarter", ink: WHITE, fl: WHITE }), COBALT),
    "silan-wordmark-flower-on-ink": solo(word({ v: "flower", ink: "#FFFFFF" }), INK),
    "silan-lockup": lockSvg({}),
    "silan-lockup-caps": lockSvg({ ...CAPS, k: 1.6 }),
    "silan-lockup-on-ink": lockSvg({ ink: "#FFFFFF" }, COBALT, WHITE, INK),
    "silan-lockup-on-cobalt": lockSvg({ ink: WHITE }, WHITE, COBALT, COBALT),
  };
  for (const [k, v] of Object.entries(masters)) {
    const dir = k.startsWith("silan-lockup") ? "lockup" : "wordmark";
    write(`${B}/${dir}/${k}.svg`, v);
  }
  return Object.keys(masters).length;
}
