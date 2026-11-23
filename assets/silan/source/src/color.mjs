// port of /tmp/alice-brand/color/ok.mjs + palette2.mjs with V=white
// writes B/color/{palette.json,silan-theme.json,contrast.json,tokens.css}
import fs from "fs";
import { B, write } from "./common.mjs";

const hex2rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
const rgb2hex = (r) =>
  "#" +
  r
    .map((v) =>
      Math.round(Math.min(1, Math.max(0, v)) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")
    .toUpperCase();
const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const gam = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
function toOklch(h) {
  const [r, g, b] = hex2rgb(h).map(lin);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b),
    m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b),
    s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    Bv = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [L, Math.hypot(A, Bv), ((Math.atan2(Bv, A) * 180) / Math.PI + 360) % 360];
}
function lchRgb(L, C, H) {
  const a = C * Math.cos((H * Math.PI) / 180),
    b = C * Math.sin((H * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3,
    m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3,
    s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}
function fromOklch(L, C, H) {
  let c = C;
  for (let i = 0; i < 60; i++) {
    const r = lchRgb(L, c, H);
    if (r.every((v) => v >= -1e-4 && v <= 1 + 1e-4)) return rgb2hex(r.map(gam));
    c *= 0.97;
  }
  return rgb2hex(lchRgb(L, 0, H).map(gam));
}
const lum = (h) => {
  const [r, g, b] = hex2rgb(h).map(lin);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

const scale = (H, rows, anchors) => {
  const o = {};
  for (const [s, L, C] of rows) o[s] = anchors[s] ?? fromOklch(L, C, H);
  return o;
};
const NL = [
  [0, 1],
  [50, 0.975],
  [100, 0.955],
  [150, 0.935],
  [200, 0.91],
  [300, 0.84],
  [400, 0.7],
  [500, 0.58],
  [600, 0.47],
  [700, 0.38],
  [800, 0.3],
  [850, 0.26],
  [900, 0.222],
  [950, 0.18],
];
const NC = () => 0;
const neutral = scale(
  259,
  NL.map(([s, L]) => [s, L, NC(s)]),
  { 0: "#FFFFFF" },
);
const cobalt = scale(
  259,
  [
    [50, 0.97, 0.014],
    [100, 0.935, 0.03],
    [200, 0.87, 0.06],
    [300, 0.78, 0.09],
    [400, 0.68, 0.12],
    [500, 0.58, 0.135],
    [600, 0.491, 0.128],
    [700, 0.42, 0.11],
    [800, 0.35, 0.09],
    [900, 0.28, 0.07],
    [950, 0.23, 0.05],
  ],
  { 600: "#2F5FA8" },
);
const ochre = scale(
  78.6,
  [
    [50, 0.975, 0.02],
    [100, 0.945, 0.04],
    [200, 0.89, 0.075],
    [300, 0.8, 0.105],
    [400, 0.705, 0.12],
    [500, 0.62, 0.12],
    [600, 0.54, 0.11],
    [700, 0.46, 0.095],
    [800, 0.38, 0.075],
    [900, 0.3, 0.055],
    [950, 0.24, 0.035],
  ],
  { 400: "#C8963E" },
);
const brick = scale(
  30,
  [
    [50, 0.965, 0.018],
    [100, 0.93, 0.035],
    [200, 0.86, 0.065],
    [300, 0.76, 0.1],
    [400, 0.66, 0.13],
    [500, 0.58, 0.145],
    [600, 0.52, 0.14],
    [700, 0.45, 0.12],
    [800, 0.37, 0.09],
    [900, 0.29, 0.06],
    [950, 0.23, 0.04],
  ],
  {},
);
const moss = scale(
  145,
  [
    [50, 0.97, 0.016],
    [100, 0.94, 0.03],
    [200, 0.88, 0.055],
    [300, 0.79, 0.08],
    [400, 0.69, 0.1],
    [500, 0.6, 0.105],
    [600, 0.52, 0.095],
    [700, 0.45, 0.08],
    [800, 0.37, 0.065],
    [900, 0.29, 0.045],
    [950, 0.23, 0.03],
  ],
  {},
);
const flower = { petal: "#6F8FE6", petalLight: "#86A3EE", heart: "#F2D46A", eye: "#FFFAF0" };
const brand = {
  cobalt: "#2F5FA8",
  white: neutral[0],
  mist: neutral[50],
  ink: neutral[900],
  mute: neutral[600],
  hair: neutral[300],
  ochre: "#C8963E",
};
const S = { neutral, cobalt, ochre, brick, moss };
const n = neutral,
  c = cobalt,
  o = ochre,
  r = brick;

const light = {
  searchMatchBackground: o[200],
  searchMatchForeground: o[900],
  searchMatchActiveBackground: o[300],
  searchMatchActiveForeground: o[950],
  canvas: n[0],
  chrome: n[0],
  toolbar: n[0],
  toolbarForeground: n[900],
  toolbarBorder: n[200],
  toolbarControl: n[0],
  toolbarControlForeground: n[900],
  toolbarControlHover: n[50],
  surface: n[0],
  surfaceRaised: n[0],
  surfaceOverlay: n[0],
  text: n[900],
  textMuted: n[600],
  border: n[200],
  input: n[300],
  focus: c[600],
  accent: c[600],
  accentForeground: n[0],
  secondary: n[100],
  secondaryForeground: n[900],
  muted: n[50],
  mutedForeground: n[600],
  placeholder: n[500],
  secondaryLabel: n[600],
  iconMuted: n[500],
  error: r[600],
  errorForeground: r[700],
  errorSurface: r[50],
  warning: o[400],
  warningForeground: o[700],
  warningSurface: o[50],
  update: c[600],
  updateForeground: c[700],
  updateSurface: c[50],
  accentSurface: c[50],
  accentSurfaceForeground: n[900],
  messageSurface: n[100],
  messageForeground: n[900],
  messageAction: c[600],
  messageActionForeground: n[0],
  messageActionHover: c[700],
  codeBackground: n[50],
  codeForeground: n[900],
  sidebar: n[50],
  sidebarForeground: n[900],
  sidebarMutedForeground: n[600],
  sidebarControlSurface: n[100],
  sidebarRowHover: n[100],
  sidebarRowActive: n[150],
  sidebarRowSelected: n[150],
  sidebarBorder: n[200],
  terminalBackground: n[0],
  terminalForeground: n[900],
  terminalCursor: c[600],
  terminalSelection: c[100],
  terminalScrollbar: n[300],
  terminalScrollbarHover: n[400],
};
const dark = {
  searchMatchBackground: o[800],
  searchMatchForeground: o[50],
  searchMatchActiveBackground: o[400],
  searchMatchActiveForeground: o[950],
  canvas: n[900],
  chrome: n[900],
  toolbar: n[900],
  toolbarForeground: n[100],
  toolbarBorder: n[800],
  toolbarControl: n[850],
  toolbarControlForeground: n[100],
  toolbarControlHover: n[800],
  surface: n[900],
  surfaceRaised: n[850],
  surfaceOverlay: n[850],
  text: n[100],
  textMuted: n[400],
  border: n[800],
  input: n[700],
  focus: c[300],
  accent: c[300],
  accentForeground: c[950],
  secondary: n[850],
  secondaryForeground: n[100],
  muted: n[850],
  mutedForeground: n[400],
  placeholder: n[500],
  secondaryLabel: n[400],
  iconMuted: n[400],
  error: r[400],
  errorForeground: r[300],
  errorSurface: r[950],
  warning: o[400],
  warningForeground: o[300],
  warningSurface: o[950],
  update: c[300],
  updateForeground: c[200],
  updateSurface: c[950],
  accentSurface: c[950],
  accentSurfaceForeground: n[100],
  messageSurface: n[800],
  messageForeground: n[100],
  messageAction: c[300],
  messageActionForeground: c[950],
  messageActionHover: c[200],
  codeBackground: n[850],
  codeForeground: n[100],
  sidebar: n[950],
  sidebarForeground: n[100],
  sidebarMutedForeground: n[400],
  sidebarControlSurface: n[850],
  sidebarRowHover: n[850],
  sidebarRowActive: n[800],
  sidebarRowSelected: n[800],
  sidebarBorder: n[800],
  terminalBackground: n[900],
  terminalForeground: n[100],
  terminalCursor: c[300],
  terminalSelection: c[900],
  terminalScrollbar: n[700],
  terminalScrollbarHover: n[600],
};

// theme key order: the previous build's silan-theme.json (was themeShots.themes.json[0] upstream)
let want;
try {
  want = Object.keys(JSON.parse(fs.readFileSync(`${B}/color/silan-theme.json`, "utf8")).colors);
} catch {
  want = Object.keys(light);
}
const lc = (h) => h.toLowerCase(),
  low = (m) => Object.fromEntries(want.map((k) => [k, lc(m[k])]));
const theme = {
  id: "silan-white",
  label: "Silan 纯白",
  appearance: "light",
  colors: low(light),
  variants: { dark: low(dark) },
};

// contrast audit: [fg, bg, min, kind]
const pairs = (m) =>
  [
    ["text", "canvas", 7, "正文"],
    ["text", "surfaceRaised", 7, "正文"],
    ["textMuted", "canvas", 4.5, "次要文字"],
    ["textMuted", "surfaceRaised", 4.5, "次要文字"],
    ["secondaryLabel", "canvas", 4.5, "次要文字"],
    ["placeholder", "canvas", 3, "占位"],
    ["iconMuted", "canvas", 3, "图标"],
    ["input", "canvas", 1.5, "输入框边"],
    ["focus", "canvas", 3, "焦点环"],
    ["accentForeground", "accent", 4.5, "主按钮"],
    ["accent", "canvas", 4.5, "强调文字"],
    ["secondaryForeground", "secondary", 4.5, "次按钮"],
    ["mutedForeground", "muted", 4.5, "次要文字"],
    ["errorForeground", "canvas", 4.5, "错误"],
    ["errorForeground", "errorSurface", 4.5, "错误"],
    ["error", "canvas", 3, "错误图标"],
    ["warningForeground", "canvas", 4.5, "警告"],
    ["warningForeground", "warningSurface", 4.5, "警告"],
    ["warning", "canvas", 2, "警告图标(赭)"],
    ["updateForeground", "updateSurface", 4.5, "更新"],
    ["accentSurfaceForeground", "accentSurface", 4.5, "强调底"],
    ["messageForeground", "messageSurface", 7, "用户消息"],
    ["messageActionForeground", "messageAction", 4.5, "发送"],
    ["messageActionForeground", "messageActionHover", 4.5, "发送悬停"],
    ["codeForeground", "codeBackground", 7, "代码"],
    ["sidebarForeground", "sidebar", 7, "侧栏"],
    ["sidebarMutedForeground", "sidebar", 4.5, "侧栏次要"],
    ["sidebarForeground", "sidebarRowSelected", 7, "侧栏选中"],
    ["sidebarMutedForeground", "sidebarRowHover", 4.5, "侧栏悬停"],
    ["searchMatchForeground", "searchMatchBackground", 4.5, "搜索命中"],
    ["searchMatchActiveForeground", "searchMatchActiveBackground", 4.5, "当前命中"],
    ["terminalForeground", "terminalBackground", 7, "终端"],
    ["terminalForeground", "terminalSelection", 4.5, "终端选区"],
    ["toolbarControlForeground", "toolbarControlHover", 4.5, "工具栏"],
  ].map(([f, b, min, kind]) => ({
    fg: f,
    bg: b,
    fgHex: m[f],
    bgHex: m[b],
    ratio: +contrast(m[f], m[b]).toFixed(2),
    min,
    kind,
    ok: contrast(m[f], m[b]) >= min,
  }));
const Bc = brand;
const brandPairs = [
  ["white", "cobalt", "图标、钴蓝底字标"],
  ["ink", "mist", "雾底正文"],
  ["ink", "white", "白底正文"],
  ["white", "ink", "墨底正文"],
  ["mute", "white", "次要文字"],
  ["mute", "mist", "雾底次要"],
  ["cobalt", "white", "钴蓝文字"],
  ["cobalt", "mist", "雾底钴蓝"],
  ["ochre", "white", "赭（装饰）"],
  ["ochre", "ink", "墨底赭"],
  ["cobalt", "ink", "墨底钴蓝"],
].map(([f, b, kind]) => ({
  fg: f,
  bg: b,
  fgHex: Bc[f],
  bgHex: Bc[b],
  ratio: +contrast(Bc[f], Bc[b]).toFixed(2),
  kind,
}));
const audit = { light: pairs(light), dark: pairs(dark), brand: brandPairs };
for (const k of ["light", "dark"])
  for (const p of audit[k])
    if (!p.ok) console.log("CONTRAST FAIL", k, p.fg, "on", p.bg, p.ratio, "<", p.min);

write(
  `${B}/color/palette.json`,
  JSON.stringify(
    {
      brand,
      flower,
      scales: S,
      okl: Object.fromEntries(
        Object.entries(S).map(([k, v]) => [
          k,
          Object.fromEntries(
            Object.entries(v).map(([s, h]) => [s, toOklch(h).map((x) => +x.toFixed(3))]),
          ),
        ]),
      ),
    },
    null,
    1,
  ),
);
write(`${B}/color/silan-theme.json`, JSON.stringify(theme, null, 1));
write(`${B}/color/contrast.json`, JSON.stringify(audit, null, 1));
const css = [
  ":root {",
  ...Object.entries(brand).map(([k, v]) => `  --silan-${k}: ${v};`),
  ...Object.entries(flower).map(
    ([k, v]) => `  --silan-flower-${k.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase())}: ${v};`,
  ),
  ...Object.entries(S).flatMap(([k, v]) =>
    Object.entries(v).map(([s, h]) => `  --silan-${k}-${s}: ${h};`),
  ),
  "}",
  "",
].join("\n");
write(`${B}/color/tokens.css`, css);
