// external templates: self-contained SVGs (live text, embedded font subsets)
// + PNG renders verified to use the real fonts (document.fonts in the render page)
import fs from "fs";
import path from "path";
import { B, C, FL, flowerTransform, quarterAt, read, write } from "./common.mjs";
import { word, lockSvg } from "./typegen.mjs";
import { raster } from "./render.mjs";

const FONTDIR = `${B}/source/fonts`;
const mime = (buf) =>
  buf.subarray(0, 4).toString("latin1") === "wOF2"
    ? "font/woff2"
    : buf.readUInt32BE(0) === 0x00010000 || buf.subarray(0, 4).toString("latin1") === "OTTO"
      ? "font/ttf"
      : "font/woff";
const face = (family, weight, file) => {
  const buf = fs.readFileSync(path.join(FONTDIR, file));
  return `@font-face{font-family:'${family}';font-weight:${weight};src:url(data:${mime(buf)};base64,${buf.toString("base64")})}`;
};
// Noto Sans SC subsets fetched once into source/fonts (see fetch notes); Outfit = full local ttf
const notoFaces = [400, 500].flatMap((w) =>
  JSON.parse(read(`${FONTDIR}/noto-sc-${w}.json`)).map((f) => face("Noto Sans SC", w, f.file)),
);
export const FONT_CSS =
  notoFaces.join("") + face("Outfit", 400, "outfit400.ttf") + face("Outfit", 500, "outfit500.ttf");

// lockup svg -> {vb, inner} for nested placement
const lockupParts = (svg) => ({
  vb: svg.match(/viewBox="([^"]+)"/)[1],
  inner: svg.replace(/^<svg[^>]*>/, "").replace(/<\/svg>$/, ""),
});
const vbSize = (vb) => vb.split(" ").slice(2).map(Number);

// chinese line: Noto Sans SC; latin display: Outfit
const tNoto = (x, y, size, weight, fill, s) =>
  `<text x="${x}" y="${y}" font-family="'Noto Sans SC',sans-serif" font-weight="${weight}" font-size="${size}" fill="${fill}">${s}</text>`;
const tOutfit = (x, y, size, weight, fill, s) =>
  `<text x="${x}" y="${y}" font-family="'Outfit',sans-serif" font-weight="${weight}" font-size="${size}" fill="${fill}">${s}</text>`;

const CN = "Alice 暂且这么叫你";
const EN = "Alice, as I will call you for now.";

function ogTemplate(dark) {
  const w = 1200,
    h = 630;
  const bg = dark ? C.ink : C.white;
  const ink = dark ? C.white : C.ink;
  const mute = dark ? "#9E9E9E" : C.mute;
  const lock = lockupParts(dark ? lockSvg({ ink: C.white }, C.cobalt, C.white) : lockSvg({}));
  const [lvbW, lvbH] = vbSize(lock.vb);
  const k = 64 / word({}).capH; // wordmark cap height ≈ 64px
  const lw = +(lvbW * k).toFixed(1),
    lh = +(lvbH * k).toFixed(1);
  const tagY = Math.round(200 + lh + 54);
  const enY = tagY + 46;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
    `<style>${FONT_CSS}</style>` +
    `<rect width="${w}" height="${h}" fill="${bg}"/>` +
    `<svg x="96" y="200" width="${lw}" height="${lh}" viewBox="${lock.vb}">${lock.inner}</svg>` +
    tNoto(96, tagY, 40, 500, ink, CN) +
    tOutfit(96, enY, 24, 400, mute, EN) +
    quarterAt(w, h, 0.42 * h, dark ? C.cobalt900 : C.cobalt50) +
    `</svg>`
  );
}

function avatarTemplate(field, flower) {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400" viewBox="0 0 400 400">` +
    `<rect width="400" height="400" fill="${field}"/>` +
    `<g transform="${flowerTransform(400, 200)}"><path d="${FL}" fill="${flower}"/></g>` +
    `</svg>`
  );
}

function posterTemplate() {
  const w = 1080,
    h = 1350;
  const wd = word({ ink: C.white }); // plain i — only one flower per composition
  const k = 120 / wd.capH;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
    `<style>${FONT_CSS}</style>` +
    `<rect width="${w}" height="${h}" fill="${C.cobalt}"/>` +
    tNoto(96, 1000, 48, 500, C.white, CN) +
    `<g transform="translate(96 1180) scale(${k.toFixed(4)})">${wd.inner}</g>` +
    quarterAt(w, 0, 520, C.white, true) +
    `</svg>`
  );
}

function slidesTemplate() {
  const w = 1920,
    h = 1080;
  const lock = lockupParts(lockSvg({}));
  const [lvbW, lvbH] = vbSize(lock.vb);
  const wd = word({});
  const k = 48 / (wd.capH * 1.35); // icon height 48px
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
    `<style>${FONT_CSS}</style>` +
    `<rect width="${w}" height="${h}" fill="${C.white}"/>` +
    `<svg x="96" y="96" width="${(lvbW * k).toFixed(1)}" height="${(lvbH * k).toFixed(1)}" viewBox="${lock.vb}">${lock.inner}</svg>` +
    tNoto(96, 620, 96, 500, C.ink, "标题写在这里") +
    tNoto(96, 700, 40, 400, C.mute, "副标题 · 日期") +
    quarterAt(w, h, 0.42 * h, C.cobalt50) +
    `</svg>`
  );
}

// fonts actually used by each template, as [family, weight] for document.fonts.check
const TEMPLATES = [
  [
    "og-light",
    ogTemplate(false),
    [
      ["Noto Sans SC", 500],
      ["Outfit", 400],
    ],
  ],
  [
    "og-dark",
    ogTemplate(true),
    [
      ["Noto Sans SC", 500],
      ["Outfit", 400],
    ],
  ],
  ["avatar-cobalt", avatarTemplate(C.cobalt, C.white), []],
  ["avatar-ink", avatarTemplate(C.ink, C.cobalt300), []],
  ["poster", posterTemplate(), [["Noto Sans SC", 500]]],
  [
    "slides-cover",
    slidesTemplate(),
    [
      ["Noto Sans SC", 500],
      ["Noto Sans SC", 400],
    ],
  ],
];

// render the self-contained svg in a page, wait for the embedded fonts, verify them, shoot
async function renderTemplatePng(svg, w, h, fonts) {
  const pg = await raster();
  await pg.setViewportSize({ width: w, height: h });
  await pg.setContent(`<body style="margin:0">${svg}</body>`);
  await pg.evaluate(() => document.fonts.ready);
  const fontOk = await pg.evaluate(
    (fams) => fams.every(([family, weight]) => document.fonts.check(`${weight} 16px "${family}"`)),
    fonts,
  );
  const el = await pg.$("svg");
  const buf = await el.screenshot();
  return { buf, fontOk };
}

export async function writeTemplates() {
  const log = [];
  for (const [name, svg, fonts] of TEMPLATES) {
    const m = svg.match(/width="(\d+)" height="(\d+)"/);
    const w = +m[1],
      h = +m[2];
    write(`${B}/templates/${name}.svg`, svg);
    const { buf, fontOk } = await renderTemplatePng(svg, w, h, fonts);
    write(`${B}/templates/${name}.png`, buf);
    log.push(`${name}: ${w}x${h} fonts=${fontOk ? "ok" : "MISSING"}`);
  }
  return log;
}
