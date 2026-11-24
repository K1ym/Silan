// Silan brand handbook: handbook/content.md -> guidelines/
// silan-brand-guidelines.html (self-contained) + silan-brand-guidelines.pdf.
// Reads existing brand assets only; never regenerates them.
// Standalone: node src/handbook.mjs (also wired into build.mjs).
import fs from "fs";
import os from "os";
import path from "path";
import crypto from "crypto";
import { execFileSync } from "child_process";
import { fileURLToPath } from "url";
import { PDFDocument } from "pdf-lib";
import { B, C, FC, read, write, quarterAt } from "./common.mjs";
import { raster, closeRaster } from "./render.mjs";

const HB = `${B}/guidelines`;
const IMG = `${HB}/img`;
const SRC = fileURLToPath(new URL("..", import.meta.url));
const CONTENT = `${SRC}/handbook/content.md`;
const FONTCACHE = `${SRC}/.cache/fonts`;
const PLEX = `${SRC}/fonts/IBMPlexMono-Regular.woff2`;
const APP_SHOTS = `${SRC}/handbook`;

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const mdInline = (s) =>
  esc(s)
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/`([^`]+)`/g, "<code>$1</code>");

const svgParts = (svg) => ({
  vb: (svg.match(/viewBox="([^"]+)"/) || [])[1] || "",
  inner: svg.replace(/^<svg[^>]*>/, "").replace(/<\/svg>\s*$/, ""),
});
const vbSize = (vb) =>
  vb
    .trim()
    .split(/[\s,]+/)
    .slice(2)
    .map(Number);

let svgSeq = 0;
// inline an existing brand svg, namespacing ids so repeated instances don't collide
const inlineSvg = (rel) => {
  const raw = read(`${B}/${rel}`);
  const p = `hb${svgSeq++}-`;
  let s = raw;
  for (const m of raw.matchAll(/\sid="([^"]+)"/g)) {
    const id = m[1];
    s = s
      .split(`id="${id}"`)
      .join(`id="${p}${id}"`)
      .split(`url(#${id})`)
      .join(`url(#${p}${id})`)
      .split(`href="#${id}"`)
      .join(`href="#${p}${id}"`);
  }
  return s;
};

const fig = (inner, label, cls = "", style = "") =>
  `<figure class="fig${cls ? ` ${cls}` : ""}"${style ? ` style="${style}"` : ""}>${inner}${label ? `<div class="flabel">${esc(label)}</div>` : ""}</figure>`;
const cell = (h, inner, label) =>
  `<div class="cell" style="--h:${h}px">${inner}${label ? `<div class="flabel">${esc(label)}</div>` : ""}</div>`;
const row = (cells) => `<div class="figrow">${cells.join("")}</div>`;
const wide = (svg) => `<div class="wide">${svg}</div>`;

// raster image pipeline (app shots, key-visual + template thumbs)
const mimeOf = (p) =>
  p.endsWith(".png") ? "image/png" : p.endsWith(".webp") ? "image/webp" : "image/jpeg";
async function rasterToJpeg(src, maxW, maxH, q) {
  const pg = await raster();
  const b64 = fs.readFileSync(src).toString("base64");
  const r = await pg.evaluate(
    async ({ b64, mime, maxW, maxH, q }) => {
      const img = new Image();
      img.src = `data:${mime};base64,${b64}`;
      await img.decode();
      const s = Math.min(maxW / img.naturalWidth, maxH / img.naturalHeight, 1);
      const w = Math.max(1, Math.round(img.naturalWidth * s));
      const h = Math.max(1, Math.round(img.naturalHeight * s));
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      const ctx = c.getContext("2d");
      ctx.fillStyle = "#FFFFFF";
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      return { w, h, out: c.toDataURL("image/jpeg", q).split(",")[1] };
    },
    { b64, mime: mimeOf(src), maxW, maxH, q },
  );
  return { buf: Buffer.from(r.out, "base64"), w: r.w, h: r.h };
}

async function makeImages(log) {
  fs.mkdirSync(IMG, { recursive: true });
  const botRoles = ["eng", "qa", "res", "sec", "des", "doc", "ops", "tr"];
  const jobs = [
    [`${APP_SHOTS}/app-white-light.jpg`, 1440, 1200, 0.85, "app-white-light.jpg"],
    [`${APP_SHOTS}/app-white-dark.jpg`, 1440, 1200, 0.85, "app-white-dark.jpg"],
    [`${B}/key-visuals/src/portrait-k1.jpg`, 900, 1100, 0.8, "kv-portrait-k1.jpg"],
    [`${B}/key-visuals/src/portrait-k2.jpg`, 900, 1100, 0.8, "kv-portrait-k2.jpg"],
    [`${B}/key-visuals/src/banner-k3.jpg`, 900, 900, 0.8, "kv-banner-k3.jpg"],
    [`${B}/key-visuals/src/modern-m1.jpg`, 900, 900, 0.8, "kv-modern-m1.jpg"],
    [`${B}/key-visuals/src/modern-m2.jpg`, 900, 900, 0.8, "kv-modern-m2.jpg"],
    [`${B}/templates/og-light.png`, 560, 380, 0.8, "tpl-og-light.jpg"],
    [`${B}/templates/og-dark.png`, 560, 380, 0.8, "tpl-og-dark.jpg"],
    [`${B}/templates/poster.png`, 560, 380, 0.8, "tpl-poster.jpg"],
    [`${B}/templates/slides-cover.png`, 560, 380, 0.8, "tpl-slides-cover.jpg"],
    ...botRoles.map((r) => [`${B}/avatars/84/${r}.webp`, 168, 168, 0.9, `bot-${r}.jpg`]),
  ];
  for (const [src, w, h, q, name] of jobs) {
    try {
      const r = await rasterToJpeg(src, w, h, q);
      write(`${IMG}/${name}`, r.buf);
      log.push(`img ${name} ${r.w}x${r.h}`);
    } catch (e) {
      log.push(`img ${name} SKIP ${e.message}`);
    }
  }
  for (const f of [
    "templates/avatar-cobalt.png",
    "platform/prod/android-icon-background.png",
    "platform/prod/android-icon-foreground.png",
  ]) {
    const dst = `${IMG}/${path.basename(f)}`;
    try {
      fs.copyFileSync(`${B}/${f}`, dst);
      log.push(`img ${path.basename(f)} copy`);
    } catch (e) {
      log.push(`img ${path.basename(f)} SKIP ${e.message}`);
    }
  }
}

// content.md -> typed blocks
function parseContent() {
  const chapters = [];
  const pre = [];
  let cur = null;
  for (const raw of read(CONTENT).split("\n")) {
    const line = raw.trimEnd();
    if (!line.trim() || line === "---") continue;
    if (line.startsWith("# ")) continue; // document title -> <title>
    if (line.startsWith("## ")) {
      cur = { title: line.slice(3).trim(), lines: [] };
      chapters.push(cur);
      continue;
    }
    if (cur) cur.lines.push(line);
    else pre.push(line);
  }
  const out = chapters.map((ch) => ({ title: ch.title, blocks: toBlocks(ch.lines) }));
  out[0].pre = pre;
  return out;
}

function toBlocks(lines) {
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.startsWith("【图】")) {
      blocks.push({ t: "fig", spec: line });
      i++;
    } else if (line.startsWith("|")) {
      const rows = [];
      while (i < lines.length && lines[i].startsWith("|")) {
        rows.push(
          lines[i]
            .split("|")
            .slice(1, -1)
            .map((c) => c.trim()),
        );
        i++;
      }
      const sep = rows.length > 1 && rows[1].every((c) => /^:?-+:?$/.test(c));
      const head = sep ? rows[0] : null;
      const body = sep ? rows.slice(2) : rows.slice(1);
      blocks.push({ t: "table", head, body });
    } else if (line.startsWith("- ")) {
      const items = [];
      while (i < lines.length && lines[i].startsWith("- ")) {
        items.push(lines[i].slice(2));
        i++;
      }
      blocks.push({ t: "ul", items });
    } else if (/^\d+\. /.test(line)) {
      const items = [];
      while (i < lines.length && /^\d+\. /.test(lines[i])) {
        items.push(lines[i].replace(/^\d+\. /, ""));
        i++;
      }
      blocks.push({ t: "ol", items });
    } else if (line.startsWith("> ")) {
      blocks.push({ t: "quote", text: line.slice(2) });
      i++;
    } else {
      blocks.push({ t: "p", text: line });
      i++;
    }
  }
  return blocks;
}

// figures
function fCover() {
  const lock = svgParts(read(`${B}/lockup/silan-lockup.svg`));
  const [lvw, lvh] = vbSize(lock.vb);
  const W = 1400,
    H = 580;
  const k = 108 / lvh;
  const lw = +(lvw * k).toFixed(1),
    lh = +(lvh * k).toFixed(1);
  const art =
    `<svg viewBox="0 0 ${W} ${H}">` +
    `<rect width="${W}" height="${H}" fill="${C.white}"/>` +
    `<svg x="80" y="${((H - lh) / 2).toFixed(1)}" width="${lw}" height="${lh}" viewBox="${lock.vb}">${lock.inner}</svg>` +
    quarterAt(W, H, 0.42 * H, C.cobalt50) +
    `</svg>`;
  return fig(wide(art), "lockup/silan-lockup.svg");
}

function fIconDiagram() {
  const icon = inlineSvg("icon/silan-icon.svg");
  const inner = svgParts(read(`${B}/icon/silan-icon.svg`)).inner;
  const cx = FC,
    cy = FC;
  const diagram =
    `<svg viewBox="0 0 1024 1024" style="width:100%;height:auto;display:block">` +
    inner +
    `<path d="M${cx} 0V1024M0 ${cy}H1024" stroke="${C.cobalt200}" stroke-width="6" fill="none"/>` +
    `<circle cx="${cx}" cy="${cy}" r="18" fill="${C.white}"/>` +
    `<circle cx="${cx}" cy="${cy}" r="18" fill="none" stroke="${C.ink}" stroke-width="4"/>` +
    `<path d="M${cx - 36} ${cy}H${cx + 36}M${cx} ${cy - 36}V${cy + 36}" stroke="${C.ink}" stroke-width="4"/>` +
    `<text x="${cx}" y="72" text-anchor="middle" font-family="'IBM Plex Mono',monospace" font-size="44" fill="${C.white}">x = 880.64</text>` +
    `<text x="24" y="${cy + 16}" font-family="'IBM Plex Mono',monospace" font-size="44" fill="${C.white}">y = 880.64</text>` +
    `<text x="${cx}" y="992" text-anchor="middle" font-family="'IBM Plex Mono','Noto Sans SC',monospace" font-size="44" fill="${C.white}">花心</text>` +
    `</svg>`;
  return fig(
    `<div class="duo2"><div class="cell" style="--h:240px">${icon}</div><div class="dg">${diagram}</div></div>`,
    "icon/silan-icon.svg · 切线 x = y = 880.64，花心在交点",
    "band",
  );
}

const assetRow = (items, h, cls = "") =>
  fig(
    row(items.map(([rel, label]) => cell(h, inlineSvg(rel), label))),
    items.map(([, l]) => l).join("  "),
    cls,
  );

function fSwatches() {
  const palette = JSON.parse(read(`${B}/color/palette.json`));
  const names = {
    cobalt: "钴蓝",
    white: "白",
    mist: "雾",
    ink: "墨",
    mute: "灰",
    hair: "线",
    ochre: "赭",
  };
  const order = ["cobalt", "white", "mist", "ink", "mute", "hair", "ochre"];
  const lum = (hex) => {
    const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    const [r, g, b] = c.map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a, b) => {
    const [l1, l2] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (l1 + 0.05) / (l2 + 0.05);
  };
  const cards = order
    .map((k) => {
      const hex = palette.brand[k];
      return (
        `<div class="sw"><div class="swchip" style="background:${hex}"></div>` +
        `<div class="swname">${names[k]}</div>` +
        `<div class="mono">${hex}</div>` +
        `<div class="swratio">对白 ${ratio(hex, "#FFFFFF").toFixed(2)} : 1<br>对墨 ${ratio(hex, "#1B1B1B").toFixed(2)} : 1</div></div>`
      );
    })
    .join("");
  return fig(`<div class="swgrid">${cards}</div>`, "color/palette.json · brand", "band");
}

function fScales() {
  const palette = JSON.parse(read(`${B}/color/palette.json`));
  const names = { neutral: "中性", cobalt: "钴蓝", ochre: "赭", brick: "砖红", moss: "苔绿" };
  const rows = ["neutral", "cobalt", "ochre", "brick", "moss"]
    .map((name) => {
      const chips = Object.entries(palette.scales[name])
        .map(
          ([k, hex]) =>
            `<div class="scalechip"><div class="sc" style="background:${hex}"></div><div class="stp">${k}</div></div>`,
        )
        .join("");
      return `<div class="scalerow"><div class="scalename">${names[name]}</div><div class="scales">${chips}</div></div>`;
    })
    .join("");
  return fig(rows, "color/palette.json · scales", "band");
}

function fTypeSpecimen() {
  return fig(
    `<div class="specimen">` +
      `<div class="sp1"><span class="spA">Silan</span><span class="spB">SILAN</span></div>` +
      `<p class="sp2">Silan 与你维持值得延续的理解、经历和事情。<br>Silan, as I will call you for now.</p>` +
      `<div class="mono sp3">SILAN · BRAND · V1.1 — #2F5FA8</div>` +
      `</div>`,
    "",
    "band",
  );
}

function fStyleSpecimen() {
  const ladder = [12, 14, 16, 20, 28]
    .map(
      (s) =>
        `<div class="lad"><span class="mono ladn">${s}</span><span class="ladt" style="font-size:${s}px">Ag 字</span></div>`,
    )
    .join("");
  return fig(
    `<div class="specimen sg">` +
      `<div class="sgl">` +
      `<div class="demo-row">` +
      `<div class="demo"><div class="d-card">卡片</div><div class="dlab">卡片 · 12px</div></div>` +
      `<div class="demo"><button class="d-btn" type="button">按钮</button><div class="dlab">按钮 · 8px</div></div>` +
      `<div class="demo"><span class="d-input">输入框</span><div class="dlab">输入框 · 8px</div></div>` +
      `<div class="demo"><span class="d-tag">标签</span><div class="dlab">标签 · 6px</div></div>` +
      `</div>` +
      `<div class="d-div"></div><div class="dlab">分隔线 · 1px #E1E1E1</div>` +
      `<div class="d-load">正在读取…</div><div class="dlab">加载 · 静字</div>` +
      `</div>` +
      `<div class="sgr">` +
      `<div class="floatbox"><div class="fm">` +
      `<div class="fm-i">菜单项</div><div class="fm-i">菜单项</div><div class="fm-i">菜单项</div>` +
      `</div></div><div class="dlab">浮层 · 12px · 唯一一层阴影</div>` +
      `<div class="ladder">${ladder}</div><div class="dlab">字号五档 · 12 / 14 / 16 / 20 / 28</div>` +
      `</div>` +
      `</div>`,
    "视觉风格示意 · 值取自本章正文",
  );
}

function fAppShots() {
  return fig(
    `<div class="duo">` +
      `<div><img src="img/app-white-light.jpg" alt="silan-white-light"><div class="flabel">silan-white-light · 浅色</div></div>` +
      `<div><img src="img/app-white-dark.jpg" alt="silan-white-dark"><div class="flabel">silan-white-dark · 深色</div></div>` +
      `</div>`,
    "color/v2 真实客户端截图",
    "band",
  );
}

function fKv() {
  const groups = [
    ["古典", ["portrait-k1", "portrait-k2", "banner-k3"]],
    ["现代", ["modern-m1", "modern-m2"]],
  ];
  const html = groups
    .map(
      ([label, names]) =>
        `<div class="kvgroup"><div class="kvlabel">${label}</div>` +
        row(names.map((n) => cell(130, `<img src="img/kv-${n}.jpg" alt="${n}">`, n + ".jpg"))) +
        `</div>`,
    )
    .join("");
  return `<figure class="fig">${html}<figcaption>示例，定稿以社交与商店素材线程为准</figcaption></figure>`;
}

function fStatus() {
  const states = [
    ["idle", "静止"],
    ["thinking", "在想"],
    ["working", "做事"],
    ["waiting", "等你确认"],
    ["done", "做完"],
    ["error", "出错"],
  ];
  return fig(
    row(states.map(([s, n]) => cell(100, inlineSvg(`status/silan-${s}.svg`), n))),
    "status/silan-*.svg",
    "band",
  );
}

function fFlowers() {
  return fig(
    row(
      ["flower-natural", "flower-mono", "flower-line"].map((n) =>
        cell(200, inlineSvg(`graphics/${n}.svg`), `${n}.svg`),
      ),
    ),
    "graphics/",
  );
}

function fPattern() {
  const tile = read(`${B}/graphics/pattern-flowers.svg`);
  const inner = tile.replace(/^<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "");
  const cells = Array.from({ length: 5 }, (_, i) => i)
    .map(
      (i) =>
        `<svg x="${i * 240}" y="0" width="240" height="240" viewBox="0 0 240 240">${inner}</svg>`,
    )
    .join("");
  const strip = `<svg viewBox="0 0 1200 240">${cells}</svg>`;
  return fig(wide(strip), "graphics/pattern-flowers.svg · 240px tile × 5", "band", "--ph:190px");
}

function fTemplates() {
  return fig(
    row(
      ["og-light", "og-dark", "poster", "slides-cover"].map((n) =>
        cell(135, `<img src="img/tpl-${n}.jpg" alt="${n}">`, `${n}.png`),
      ),
    ),
    "templates/",
    "band",
  );
}

function fAndroid() {
  return fig(
    row([
      cell(
        150,
        `<img src="img/avatar-cobalt.png" alt="avatar-cobalt">`,
        "templates/avatar-cobalt.png",
      ),
      cell(
        150,
        `<div class="adaptive"><img src="img/android-icon-background.png" alt=""><img class="fg" src="img/android-icon-foreground.png" alt="android-icon-foreground"></div>`,
        "platform/prod/android-icon-{background,foreground}.png",
      ),
    ]),
    "templates/avatar-cobalt.png  platform/prod/android-icon-{background,foreground}.png",
    "band",
  );
}

function fBotAvatars() {
  const roles = [
    ["eng", "工程师 · 在做", "working"],
    ["qa", "测试 · 等你确认", "waiting"],
    ["res", "研究员 · 在想", "thinking"],
    ["sec", "秘书 · 闲着", "idle"],
    ["des", "前端 · 闲着", "idle"],
    ["doc", "校对员 · 闲着", "idle"],
    ["ops", "运维 · 没做成", "error"],
    ["tr", "翻译审校 · 闲着", "idle"],
  ];
  const botRing = (id, st) => {
    const uid = `hb-bot-${id}`;
    const c = 46,
      a = 34,
      rr = 37.5;
    let rings = "";
    if (st === "thinking")
      rings = `<circle cx="${c}" cy="${c}" r="${rr}" fill="none" stroke="${C.cobalt}" stroke-width="2"/>`;
    else if (st === "working")
      rings =
        `<circle cx="${c + 2.8}" cy="${c + 2.8}" r="${rr}" fill="none" stroke="${C.ochre}" stroke-width="2"/>` +
        `<circle cx="${c}" cy="${c}" r="${rr}" fill="none" stroke="${C.cobalt}" stroke-width="2"/>`;
    else if (st === "waiting")
      rings = `<circle cx="${c}" cy="${c}" r="${rr}" fill="none" stroke="${C.ochre}" stroke-width="2.6"/>`;
    else if (st === "error")
      rings =
        `<circle cx="${c + 2.8}" cy="${c + 2.8}" r="${rr}" fill="none" stroke="${C.brick600}" stroke-width="2"/>` +
        `<circle cx="${c}" cy="${c}" r="${rr}" fill="none" stroke="#7A7A7A" stroke-width="2"/>`;
    return (
      `<svg viewBox="0 0 92 92" style="height:var(--h);width:auto;display:block">` +
      `<defs><clipPath id="${uid}"><circle cx="${c}" cy="${c}" r="${a}"/></clipPath></defs>` +
      `<circle cx="${c}" cy="${c}" r="${a}" fill="#FFFFFF"/>` +
      `<image href="img/bot-${id}.jpg" x="${c - a}" y="${c - a}" width="${2 * a}" height="${2 * a}" clip-path="url(#${uid})"/>` +
      `<circle cx="${c}" cy="${c}" r="${a - 0.5}" fill="none" stroke="#E1E1E1" stroke-width="1"/>` +
      rings +
      `</svg>`
    );
  };
  return fig(
    row(roles.map(([id, label, st]) => cell(82, botRing(id, st), label))),
    "avatars/ & avatar-composer/ · 四分之三向右纸墨木刻小像与五态环（mod:bXX-cXX-hXX-fXX-gXX）",
    "band",
  );
}

function fEmptyStates() {
  const items = [
    ["inbox-clear", "要我的清空"],
    ["no-bots", "还没有 Bot"],
    ["no-notes", "还没有笔记"],
    ["no-memories", "刚认识"],
    ["offline", "连不上机器"],
    ["search-empty", "无匹配结果"],
  ];
  return fig(
    row(items.map(([id, label]) => cell(92, inlineSvg(`empty/${id}.svg`), `${id}.svg · ${label}`))),
    "empty/*.svg · 素净纸版线描空状态（支持深浅色变量）",
    "band",
  );
}

function fTrayIcons() {
  const macLight = `<div style="background:#F0F0F0;border:1px solid #E1E1E1;border-radius:8px;padding:12px 18px;display:flex;gap:18px;align-items:center">${inlineSvg("tray/macos-trayTemplate.svg")}${inlineSvg("tray/macos-tray-attentionTemplate.svg")}</div>`;
  const macDarkInner = (rel) => inlineSvg(rel).replaceAll("#000000", "#FFFFFF");
  const macDark = `<div style="background:#1B1B1B;border-radius:8px;padding:12px 18px;display:flex;gap:18px;align-items:center">${macDarkInner("tray/macos-trayTemplate.svg")}${macDarkInner("tray/macos-tray-attentionTemplate.svg")}</div>`;
  const cross = ["idle", "working", "waiting", "error"].map((st) =>
    cell(44, inlineSvg(`tray/tray-${st}.svg`), `tray-${st}`),
  );
  return fig(
    row([
      cell(46, macLight, "macOS Template（浅栏）"),
      cell(46, macDark, "macOS Template（深栏反色）"),
      ...cross,
    ]),
    "tray/ · macOS 菜单栏单色模板与跨平台四态系统托盘图标",
    "band",
  );
}

const FIGURES = {
  0: [fCover],
  3: [
    fIconDiagram,
    () =>
      assetRow(
        [
          ["icon/silan-icon-ink.svg", "silan-icon-ink.svg"],
          ["icon/silan-icon-mist.svg", "silan-icon-mist.svg"],
        ],
        140,
        "band",
      ),
    () =>
      assetRow(
        [
          ["wordmark/silan-wordmark.svg", "silan-wordmark.svg"],
          ["wordmark/silan-wordmark-caps.svg", "silan-wordmark-caps.svg"],
        ],
        64,
        "band",
      ),
    () =>
      assetRow(
        [
          ["wordmark/silan-wordmark.svg", "silan-wordmark.svg"],
          ["wordmark/silan-wordmark-flower.svg", "silan-wordmark-flower.svg"],
          ["wordmark/silan-wordmark-quarter.svg", "silan-wordmark-quarter.svg"],
        ],
        64,
        "band",
      ),
    () =>
      assetRow(
        [
          ["lockup/silan-lockup.svg", "silan-lockup.svg"],
          ["lockup/silan-lockup-caps.svg", "silan-lockup-caps.svg"],
          ["lockup/silan-lockup-on-ink.svg", "silan-lockup-on-ink.svg"],
          ["lockup/silan-lockup-on-cobalt.svg", "silan-lockup-on-cobalt.svg"],
        ],
        76,
        "band",
      ),
    () =>
      assetRow(
        [
          ["icon/channels/prod/silan-icon.svg", "channels/prod"],
          ["icon/channels/nightly/silan-icon.svg", "channels/nightly"],
          ["icon/channels/dev/silan-icon.svg", "channels/dev"],
        ],
        110,
        "band",
      ),
    fAndroid,
  ],
  4: [
    () =>
      fig(wide(inlineSvg("usage/clearspace.svg")), "usage/clearspace.svg", "band", "--ph:300px"),
    () => fig(wide(inlineSvg("usage/misuse.svg")), "usage/misuse.svg", "band", "--ph:360px"),
  ],
  5: [fSwatches, fScales, fAppShots],
  6: [fTypeSpecimen],
  7: [fStyleSpecimen],
  8: [fKv, fBotAvatars],
  9: [fStatus],
  10: [
    fFlowers,
    fPattern,
    () => fig(wide(inlineSvg("graphics/corner-quarter.svg")), "graphics/corner-quarter.svg"),
    fEmptyStates,
  ],
  12: [fTemplates, fTrayIcons],
};

// README "## Files" section -> list html for chapter 12
function readmeFilesHtml() {
  const md = read(`${B}/README.md`);
  const sec = (md.split(/^## Files\s*$/m)[1] || "").split(/^## /m)[0];
  const items = [];
  let cur = null;
  for (const l of sec.split("\n")) {
    if (l.startsWith("- ")) {
      if (cur) items.push(cur);
      cur = l.slice(2);
    } else if (cur !== null && l.trim()) {
      cur += " " + l.trim();
    } else if (!l.trim()) {
      if (cur) items.push(cur);
      cur = null;
    }
  }
  if (cur) items.push(cur);
  return `<ul class="files">${items.map((i) => `<li>${mdInline(i)}</li>`).join("")}</ul>`;
}

function blockHtml(b) {
  switch (b.t) {
    case "p":
      return `<p>${mdInline(b.text)}</p>`;
    case "quote":
      return `<blockquote><p>${mdInline(b.text)}</p></blockquote>`;
    case "ul":
      return `<ul>${b.items.map((i) => `<li>${mdInline(i)}</li>`).join("")}</ul>`;
    case "ol":
      return `<ol>${b.items.map((i) => `<li>${mdInline(i)}</li>`).join("")}</ol>`;
    case "table": {
      const head = b.head
        ? `<thead><tr>${b.head.map((c) => `<th>${mdInline(c)}</th>`).join("")}</tr></thead>`
        : "";
      const body = b.body
        .map((r) => `<tr>${r.map((c) => `<td>${mdInline(c)}</td>`).join("")}</tr>`)
        .join("");
      return `<div class="tablewrap"><table>${head}<tbody>${body}</tbody></table></div>`;
    }
    default:
      return "";
  }
}

// 00 目录 -> generated list with page numbers (pages = chapter idx -> pdf page)
function tocHtml(chapters, pages) {
  const items = chapters
    .slice(2)
    .map((ch, i) => {
      const idx = i + 2;
      const pg = pages ? String(pages[idx] ?? "").padStart(2, "0") : "00";
      return `<li><span>${mdInline(ch.title)}</span><span class="tpg">${pg}</span></li>`;
    })
    .join("");
  return `<ul class="toc">${items}</ul>`;
}

function chapterHtml(ch, idx, chapters, tocPages) {
  if (ch.title === "封面") {
    return (
      `<section class="chapter cover" id="ch-${idx}">` +
      `<h1>Silan 品牌手册<span class="chmark">ZXQ${idx}</span></h1>` +
      `<p class="subtitle">v1.1 · 2026 年 11 月</p>` +
      fCover() +
      `</section>`
    );
  }
  const builders = FIGURES[idx] || [];
  let n = 0;
  const body = ch.blocks
    .map((b) => (b.t === "fig" ? (builders[n++]?.(b.spec) ?? "") : blockHtml(b)))
    .join("\n");
  const files = idx === 13 ? readmeFilesHtml() : "";
  const toc = idx === 1 ? tocHtml(chapters, tocPages) : "";
  return `<section class="chapter" id="ch-${idx}"><h2>${mdInline(ch.title)}<span class="chmark">ZXQ${idx}</span></h2>\n${body}\n${files}\n${toc}</section>`;
}

// fonts
const SAFE_ASCII =
  " ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789.,:;!?@#%&*+-/=()[]{}<>_~'\"“”‘’—…·/|\\^`$€£¥§¶†‡•‣◦※→←↑↓↔∞≈≠≤≥±×÷°′″‴℃℉";

async function gfFaces(family, weight, text) {
  const key = crypto
    .createHash("sha1")
    .update(`${family}|${weight}|${text}`)
    .digest("hex")
    .slice(0, 16);
  fs.mkdirSync(FONTCACHE, { recursive: true });
  const manPath = `${FONTCACHE}/${key}.json`;
  if (fs.existsSync(manPath)) {
    return JSON.parse(read(manPath)).faces.map((f) => ({
      buf: fs.readFileSync(`${FONTCACHE}/${f.file}`),
      range: f.range,
    }));
  }
  const css = await (
    await fetch(
      `https://fonts.googleapis.com/css2?family=${family}:wght@${weight}&text=${encodeURIComponent(text)}`,
      {
        headers: {
          "user-agent":
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        },
      },
    )
  ).text();
  if (!css.includes("@font-face")) throw new Error(`GF ${family} ${weight}: ${css.slice(0, 160)}`);
  const faces = [...css.matchAll(/@font-face\s*\{([^}]+)\}/g)].map((m) => m[1]);
  const out = [];
  const manifest = [];
  for (const [i, fc] of faces.entries()) {
    const u = fc.match(/url\((https:[^)]+)\)/)?.[1];
    if (!u) continue;
    const range = fc.match(/unicode-range:\s*([^;]+);/)?.[1]?.trim() ?? "";
    const buf = Buffer.from(await (await fetch(u)).arrayBuffer());
    const file = `${key}-${i}.woff2`;
    fs.writeFileSync(`${FONTCACHE}/${file}`, buf);
    manifest.push({ file, range });
    out.push({ buf, range });
  }
  write(manPath, JSON.stringify({ family, weight, faces: manifest }));
  return out;
}

const faceCss = (fam, w, faces) =>
  faces
    .map((f) => {
      const mime = f.buf.subarray(0, 4).toString("latin1") === "wOF2" ? "font/woff2" : "font/ttf";
      return (
        `@font-face{font-family:'${fam}';font-weight:${w};font-style:normal;` +
        `src:url(data:${mime};base64,${f.buf.toString("base64")})` +
        `${f.range ? `;unicode-range:${f.range}` : ""}}`
      );
    })
    .join("\n");

async function buildFonts(bodyHtml, log) {
  const text = bodyHtml.replace(/<style[\s\S]*?<\/style>/g, "").replace(/<[^>]+>/g, "");
  const chars = [...new Set([...text].filter((c) => c.trim()))].join("");
  const subset = SAFE_ASCII + chars;
  const css = [];
  for (const [fam, w] of [
    ["Noto Sans SC", 400],
    ["Noto Sans SC", 500],
    ["Outfit", 400],
    ["Outfit", 500],
  ]) {
    const famUrl = fam === "Noto Sans SC" ? "Noto+Sans+SC" : fam;
    const faces = await gfFaces(famUrl, w, subset);
    css.push(faceCss(fam, w, faces));
    log.push(`font ${fam} ${w}: ${faces.length} face(s)`);
  }
  const plex = fs.readFileSync(PLEX);
  css.push(
    `@font-face{font-family:'IBM Plex Mono';font-weight:400;font-style:normal;src:url(data:font/woff2;base64,${plex.toString("base64")})}`,
  );
  log.push("font IBM Plex Mono 400: whole file");
  return css.join("\n");
}

const PAGE_CSS = `
@page{size:A4 landscape;margin:14mm 16mm}
*{box-sizing:border-box}
html{-webkit-print-color-adjust:exact;print-color-adjust:exact}
body{margin:0;background:#fff;color:${C.ink};font-family:'Outfit','Noto Sans SC',sans-serif;font-size:20px;line-height:1.75}
.mono{font-family:'IBM Plex Mono',monospace}
code{font-family:'IBM Plex Mono',monospace;font-size:.85em;background:${C.mist};padding:1px 6px;border-radius:6px}
.wrap{max-width:980px;margin:0 auto;padding:0 16px}
@media print{.wrap{max-width:none;padding:0}}
.chapter{padding:9mm 0 4mm}
.chapter.cover{padding-top:0}
.chapter.cover + .chapter{margin-top:0}
h2{font-size:40px;font-weight:500;line-height:1.3;margin:0 0 10px;break-after:avoid}
p{margin:16px 0;max-width:720px}
strong{font-weight:500}
ul,ol{margin:16px 0;padding-left:1.5em;max-width:720px}
li{margin:7px 0}
blockquote{margin:22px 0;padding:2px 0 2px 24px;border-left:2px solid ${C.hair};max-width:720px}
blockquote p{font-size:24px;line-height:1.6;margin:0}
.tablewrap{overflow-x:auto;margin:20px 0;max-width:720px}
table{border-collapse:collapse;width:100%;font-size:16px;break-inside:avoid}
th,td{border-bottom:1px solid #E1E1E1;padding:10px 16px 10px 0;text-align:left;vertical-align:top}
th{font-weight:500;color:${C.mute};font-size:14px;border-bottom:1px solid #CACACA}
.fig{margin:28px 0;max-width:960px;break-inside:avoid}
.figrow{display:flex;flex-wrap:wrap;gap:28px;align-items:flex-end}
.cell{display:flex;flex-direction:column;gap:10px;align-items:flex-start}
.cell svg,.cell img{height:var(--h);width:auto;max-width:100%;display:block}
.wide svg{width:100%;height:auto;display:block}
.flabel{font-family:'IBM Plex Mono',monospace;font-size:11px;letter-spacing:.05em;color:${C.mute}}
figcaption{font-size:16px;color:${C.mute};margin-top:14px}
.duo{display:grid;grid-template-columns:1fr 1fr;gap:20px}
.duo img{width:100%;height:auto;display:block;border:1px solid #E1E1E1;border-radius:12px}
@media(max-width:640px){.duo{grid-template-columns:1fr}}
.duo2{display:flex;gap:32px;align-items:flex-start;flex-wrap:wrap}
.duo2 .dg{flex:1;min-width:300px;max-width:440px}
.adaptive{position:relative;height:var(--h);aspect-ratio:1/1;border-radius:22%;overflow:hidden}
.adaptive img{position:absolute;inset:0;width:100%;height:100%}
.swgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:14px;margin:8px 0 4px}
.swchip{height:72px;border:1px solid #E1E1E1;border-radius:6px}
.swname{font-size:20px;font-weight:500;margin-top:10px}
.swratio{font-family:'IBM Plex Mono',monospace;font-size:11px;color:${C.mute};margin-top:6px;line-height:1.6}
.scalerow{margin:16px 0}
.scalename{font-size:16px;font-weight:500;margin-bottom:8px}
.scales{display:flex;flex-wrap:wrap;gap:6px}
.scalechip{width:46px}
.sc{height:40px;border:1px solid #E1E1E1;border-radius:4px}
.stp{font-family:'IBM Plex Mono',monospace;font-size:11px;color:${C.mute};text-align:center;margin-top:5px}
.specimen{border:1px solid #E1E1E1;border-radius:12px;padding:28px;margin:8px 0}
.sp1{display:flex;align-items:baseline;gap:36px;flex-wrap:wrap}
.spA{font-family:'Outfit',sans-serif;font-size:72px;font-weight:400;line-height:1}
.spB{font-family:'Outfit',sans-serif;font-size:72px;font-weight:500;letter-spacing:.12em;line-height:1}
.sp2{font-size:24px;line-height:1.6;margin:30px 0 20px;max-width:640px}
.sp3{font-size:12px;letter-spacing:.12em;color:${C.mute}}
.sg{display:grid;grid-template-columns:1fr 1fr;gap:32px}
@media(max-width:720px){.sg{grid-template-columns:1fr}}
.demo-row{display:flex;flex-wrap:wrap;gap:20px;align-items:flex-end}
.demo{display:flex;flex-direction:column;gap:10px;align-items:flex-start}
.d-card{background:${C.white};border:1px solid #CACACA;border-radius:12px;padding:18px 22px;font-size:16px}
.d-btn{background:${C.cobalt};color:#fff;border:0;border-radius:8px;padding:12px 22px;font-family:inherit;font-size:16px;font-weight:500;cursor:default}
.d-input{display:inline-block;background:${C.white};border:1px solid #CACACA;border-radius:8px;padding:12px 16px;font-size:16px;color:${C.mute}}
.d-tag{display:inline-block;background:${C.cobalt50};color:${C.ink};border-radius:6px;padding:8px 14px;font-size:14px;font-weight:500}
.dlab{font-family:'IBM Plex Mono',monospace;font-size:11px;letter-spacing:.05em;color:${C.mute}}
.d-div{border:0;border-top:1px solid #E1E1E1;margin:22px 0 10px}
.d-load{font-size:16px;color:${C.mute};margin:6px 0 10px}
.floatbox{background:${C.mist};border-radius:12px;padding:28px;display:flex;justify-content:flex-end}
.fm{background:${C.white};border-radius:12px;padding:8px;width:220px;box-shadow:0 8px 24px rgba(27,27,27,.08),0 0 0 1px rgba(27,27,27,.06)}
.fm-i{padding:10px 14px;font-size:16px;border-bottom:1px solid #E1E1E1}
.fm-i:last-child{border-bottom:0}
.ladder{margin-top:18px}
.lad{display:flex;align-items:baseline;gap:16px;margin:10px 0}
.ladn{font-size:11px;color:${C.mute};width:24px}
.kvgroup{margin:10px 0 4px}
.kvlabel{font-family:'IBM Plex Mono',monospace;font-size:12px;letter-spacing:.12em;color:${C.cobalt};margin-bottom:12px}
ul.files{font-size:16px;line-height:1.7;columns:1}
@media print{ul.files{font-size:13.5px;line-height:1.55;columns:2;column-gap:36px}}
.cover .eyebrow{font-size:12px;letter-spacing:.14em;color:${C.mute};margin-bottom:26px}
.cover h1{font-size:88px;font-weight:500;line-height:1.08;margin:0 0 14px;letter-spacing:-.01em}
.cover .subtitle{font-size:24px;color:${C.mute};margin:0 0 40px}
.cover .docnote{font-size:16px;color:${C.mute};max-width:720px;margin:0 0 8px}
.chmark{font-family:'IBM Plex Mono',monospace;font-size:8px;color:#fff;font-style:normal;letter-spacing:0}
.toc{list-style:none;padding:0;margin:18px 0 6px;max-width:720px;columns:2;column-gap:40px}
.toc li{display:flex;justify-content:space-between;gap:16px;padding:7px 0;border-bottom:1px solid #E1E1E1;font-size:16px;margin:0;break-inside:avoid}
.toc .tpg{font-family:'IBM Plex Mono',monospace;color:${C.mute};flex:none}
@media print{
@page{size:A4 landscape;margin:13mm 15mm 17mm}
body{font-size:19px;line-height:1.4}
.wrap{max-width:none;padding:0}
.chapter{padding:5mm 0 3mm;break-before:page;display:flow-root}
.chapter.cover{padding-top:0;break-before:auto}
.chapter.cover + .chapter{margin-top:0}
.chapter>*:not(.fig){max-width:716px}
h2{font-size:32px;margin-bottom:8px}
p{margin:10px 0}
ul,ol{margin:10px 0}
li{margin:4px 0}
blockquote{margin:16px 0}
blockquote p{font-size:20px;line-height:1.5}
.tablewrap{display:flow-root;margin:14px 0}
table{font-size:13px}
th,td{padding:4px 14px 4px 0}
.fig{float:right;width:36%;clear:right;margin:0 0 10px 18px;max-width:none}
.fig.band{float:none;clear:both;width:100%;margin:10px 0;max-width:100%}
.fig.band .duo{max-width:780px}
.specimen{padding:16px}
.fig:not(.band) .specimen{padding:12px}
.fig:not(.band) .sg{gap:14px}
.fig:not(.band) .fm{width:100%}
.fig:not(.band) .floatbox{padding:14px}
.spA,.spB{font-size:56px}
.sp2{font-size:19px;margin:18px 0 12px}
.sg{gap:20px}
.d-div{margin:16px 0 8px}
.lad{margin:7px 0}
.fig .figrow{gap:12px}
.fig .cell svg,.fig .cell img{height:calc(var(--h)*.72)}
.fig .adaptive{height:calc(var(--h)*.72)}
.fig.band .cell svg,.fig.band .cell img{height:calc(var(--h)*1.05)}
.fig.band .adaptive{height:calc(var(--h)*1.05)}
.fig.band .wide svg{height:var(--ph,280px);width:auto;max-width:100%}
.flabel{font-size:10px}
figcaption{font-size:13.5px;margin-top:8px}
.duo2 .dg{max-width:320px}
.chapter.cover .fig{float:none;width:auto;margin:0;clear:none;break-inside:avoid}
.cover h1{font-size:80px}
.cover .subtitle{font-size:21px;margin:0 0 24px}
.toc{columns:2;column-gap:36px;margin:12px 0}
.toc li{font-size:15px;padding:6px 0}
p,li{orphans:3;widows:3}
.chapter h2{break-after:avoid}
}
`;

// document
function buildBody(chapters, tocPages) {
  return chapters.map((ch, idx) => chapterHtml(ch, idx, chapters, tocPages)).join("\n");
}

const DOC_HEAD = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Silan 品牌手册</title>
<style>
`;

const TMP = path.join(os.tmpdir(), "silan-brand-handbook");

// chapter idx -> first pdf page, from invisible ZXQn markers in the text layer
function pageMap(pdfPath) {
  const txt = execFileSync("pdftotext", [pdfPath, "-"], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const pages = txt.split("\f");
  if (pages.length && !pages[pages.length - 1].trim()) pages.pop();
  const start = {};
  pages.forEach((t, i) => {
    const m = t.replace(/\s+/g, "").match(/ZXQ(\d+)/);
    if (m) start[+m[1]] = i + 1;
  });
  return { start, total: pages.length };
}

const footerName = (title) => title.replace(/^\d+\s*·\s*/, "");

export async function writeHandbook() {
  const log = [];
  const t0 = Date.now();
  const chapters = parseContent();
  log.push(`content: ${chapters.length} chapters`);
  await makeImages(log);

  const pg = await raster();
  const htmlUrl = `file://${HB}/silan-brand-guidelines.html`;
  const render = async (body, fontCss) => {
    const doc = `${DOC_HEAD}${fontCss}\n${PAGE_CSS}</style>\n</head>\n<body><div class="wrap">\n${body}\n</div></body></html>\n`;
    write(`${HB}/silan-brand-guidelines.html`, doc);
    await pg.goto(htmlUrl, { waitUntil: "load" });
    await pg.evaluate(() => document.fonts.ready);
    await pg.evaluate(() =>
      Promise.all([...document.images].map((i) => (i.complete ? 0 : i.decode().catch(() => 0)))),
    );
    return doc;
  };
  const mkpdf = (p) => pg.pdf({ path: p, preferCSSPageSize: true, printBackground: true });

  // pass 1: probe pagination (TOC page numbers are placeholders)
  fs.mkdirSync(TMP, { recursive: true });
  const body1 = buildBody(chapters, null);
  const fontCss = await buildFonts(body1, log);
  await render(body1, fontCss);
  const probe = `${TMP}/pass1.pdf`;
  await mkpdf(probe);
  const { start, total } = pageMap(probe);
  log.push(`pages: ${total}, chapter starts: ${Object.keys(start).length}`);

  // pass 2: real TOC page numbers, then running footers via pdf-lib
  const body2 = buildBody(chapters, start);
  const doc2 = await render(body2, fontCss);
  log.push(`html ${(doc2.length / 1024).toFixed(0)}KB`);
  const bare = `${TMP}/pass2.pdf`;
  await mkpdf(bare);

  try {
    const order = Object.entries(start)
      .map(([i, p]) => ({ i: +i, p }))
      .sort((a, b) => a.p - b.p);
    const pdfDoc = await PDFDocument.load(fs.readFileSync(bare));
    const pdfPages = pdfDoc.getPages();
    if (pdfPages.length !== total)
      log.push(`warn: pass2 pages ${pdfPages.length} != probe ${total}`);
    const names = [];
    let cur = 0,
      k = 0;
    for (let p = 1; p <= pdfPages.length; p++) {
      while (k < order.length && order[k].p <= p) cur = order[k++].i;
      names.push(footerName(chapters[cur].title));
    }
    const strips = await pg.evaluate(
      async (items) => {
        await document.fonts.ready;
        return items.map(({ name, page }) => {
          const c = document.createElement("canvas");
          c.width = 2000;
          c.height = 28;
          const x = c.getContext("2d");
          x.scale(2, 2);
          x.font = "10px 'IBM Plex Mono','Noto Sans SC',monospace";
          x.fillStyle = "#5B5B5B";
          x.textBaseline = "middle";
          x.fillText(`Silan 品牌手册 · ${name} · ${page}`, 1, 7);
          return c.toDataURL("image/png").split(",")[1];
        });
      },
      names.map((name, i) => ({ name, page: i + 1 })),
    );
    for (let i = 0; i < pdfPages.length; i++) {
      const img = await pdfDoc.embedPng(Buffer.from(strips[i], "base64"));
      pdfPages[i].drawImage(img, { x: 42.5, y: 10, width: 756.7, height: 10.6 });
    }
    write(`${HB}/silan-brand-guidelines.pdf`, Buffer.from(await pdfDoc.save()));
    log.push(`footers: ${pdfPages.length} pages`);
  } catch (e) {
    fs.copyFileSync(bare, `${HB}/silan-brand-guidelines.pdf`);
    log.push(`footers SKIP ${e.message}`);
  }
  const pdfSize = fs.statSync(`${HB}/silan-brand-guidelines.pdf`).size;
  log.push(`pdf ${(pdfSize / 1048576).toFixed(2)}MB`);
  log.push(`done in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  return log;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  for (const l of await writeHandbook()) console.log(`hb ${l}`);
  await closeRaster();
}
