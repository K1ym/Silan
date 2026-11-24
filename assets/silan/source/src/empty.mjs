// Quiet printmaking empty-state illustrations -> B/empty/*.svg + silan-empty.css + manifest.json
// Themeable via --silan-empty-* CSS custom properties (with light-mode hex fallbacks).
import { B, C, FL, QUARTER, write } from "./common.mjs";

const V = {
  paper: `var(--silan-empty-paper,${C.white})`,
  mist: `var(--silan-empty-mist,${C.mist})`,
  wash: `var(--silan-empty-wash,${C.cobalt50})`,
  ochreWash: `var(--silan-empty-ochre-wash,#FCEAD0)`,
  line: `var(--silan-empty-line,#E1E1E1)`,
  rule: `var(--silan-empty-rule,${C.hair})`,
  muted: `var(--silan-empty-muted,#9E9E9E)`,
  ink: `var(--silan-empty-ink,${C.ink})`,
  cobalt: `var(--silan-empty-cobalt,${C.cobalt})`,
  ochre: `var(--silan-empty-ochre,${C.ochre})`,
};

const regCross = (x, y, s = 3.5, col = V.rule) =>
  `<path d="M${x - s} ${y}H${x + s}M${x} ${y - s}V${y + s}" stroke="${col}" stroke-width="1" stroke-linecap="round"/>`;

const cornerTicks = (x, y, w, h, l = 5, col = V.rule) =>
  `<path d="M${x} ${y + l}V${y}H${x + l}M${x + w - l} ${y}H${x + w}V${y + l}M${x} ${y + h - l}V${y + h}H${x + l}M${x + w - l} ${y + h}H${x + w}V${y + h - l}" fill="none" stroke="${col}" stroke-width="1" stroke-linecap="round"/>`;

const wrap = (inner, w = 200, h = 140) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" fill="none">${inner}</svg>`;

export function writeEmpty() {
  // 01 corner-calm: full two-plate corner/page forget-me-not for calm full-page empty states (ui-inbox, ui-her3)
  write(
    `${B}/empty/corner-calm.svg`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="520" height="520" viewBox="-1.08 -1.08 2.16 2.16" fill="none">` +
      `<path d="${FL}" fill="${V.wash}"/>` +
      `<path d="${FL}" transform="translate(-0.035 -0.035)" stroke="${V.ochre}" stroke-width="0.009" opacity="0.82"/>` +
      `</svg>`,
  );

  // 02 inbox-clear: 「要我的」都处理完了 — settled archival tray, aligned registration crosses, calm flower seal
  write(
    `${B}/empty/inbox-clear.svg`,
    wrap(
      `<rect x="34" y="24" width="132" height="92" rx="12" fill="${V.mist}"/>` +
        `<rect x="42" y="32" width="116" height="76" rx="8" fill="${V.paper}" stroke="${V.line}" stroke-width="1"/>` +
        regCross(54, 44, 3) +
        regCross(146, 96, 3) +
        `<g transform="translate(100 70.9) scale(22.5)">` +
        `<path d="${FL}" fill="${V.wash}" stroke="${V.cobalt}" stroke-width="0.052"/>` +
        `<circle cx="0" cy="0" r="0.095" fill="${V.ochre}"/>` +
        `</g>`,
    ),
  );

  // 03 no-bots: 还没有 Bot — uninked circular 3/4 companion woodblock mount + registration ticks
  write(
    `${B}/empty/no-bots.svg`,
    wrap(
      cornerTicks(46, 20, 108, 100, 6) +
        `<circle cx="100" cy="68" r="38" fill="${V.paper}" stroke="${V.rule}" stroke-width="1" stroke-dasharray="4 3"/>` +
        `<defs><clipPath id="silan-empty-bot-clip"><circle cx="100" cy="68" r="33"/></clipPath></defs>` +
        `<g clip-path="url(#silan-empty-bot-clip)">` +
        `<circle cx="100" cy="68" r="33" fill="${V.wash}"/>` +
        // 3/4 right-facing quiet companion bust guide
        `<path d="M76 104C78 92 87 86 101 86C113 86 121 92 123 104" fill="${V.paper}" stroke="${V.cobalt}" stroke-width="1.2" stroke-linecap="round"/>` +
        `<path d="M90 52C90 44 96 39 104 39C112 39 117 45 117 54C117 63 113 70 106 72L104 86H94L95 72C90 70 87 65 87 60C85 59 85 55 88 54" fill="${V.paper}" stroke="${V.cobalt}" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/>` +
        `<rect x="103.5" y="53" width="2.2" height="5.2" rx="1.1" fill="${V.cobalt}"/>` +
        `<rect x="110.5" y="53" width="2.2" height="5.2" rx="1.1" fill="${V.cobalt}"/>` +
        `</g>` +
        `<circle cx="127" cy="95" r="10" fill="${V.paper}" stroke="${V.line}" stroke-width="1"/>` +
        `<path d="M127 91V99M123 95H131" stroke="${V.cobalt}" stroke-width="1.4" stroke-linecap="round"/>`,
    ),
  );

  // 04 no-notes: 还没有笔记 — "一列纸": stacked sheets, 2px ochre authorship margin, corner quarter watermark
  write(
    `${B}/empty/no-notes.svg`,
    wrap(
      `<rect x="62" y="18" width="84" height="98" rx="8" fill="${V.mist}" stroke="${V.line}" stroke-width="1"/>` +
        `<defs><clipPath id="silan-empty-note-clip"><rect x="54" y="24" width="84" height="98" rx="8"/></clipPath></defs>` +
        `<g clip-path="url(#silan-empty-note-clip)">` +
        `<rect x="54" y="24" width="84" height="98" rx="8" fill="${V.paper}"/>` +
        `<g transform="translate(138 122) scale(34)"><path d="${QUARTER}" fill="${V.wash}"/></g>` +
        `</g>` +
        `<rect x="54" y="24" width="84" height="98" rx="8" stroke="${V.line}" stroke-width="1"/>` +
        `<path d="M66 40V76" stroke="${V.ochre}" stroke-width="2" stroke-linecap="round"/>` +
        `<path d="M74 44H116M74 56H122M74 68H104M66 88H112" stroke="${V.line}" stroke-width="1.5" stroke-linecap="round"/>`,
    ),
  );

  // 05 no-memories: 「她记得」刚认识 — archival specimen card with pressed forget-me-not & blank index lines
  write(
    `${B}/empty/no-memories.svg`,
    wrap(
      `<rect x="30" y="26" width="140" height="88" rx="10" fill="${V.paper}" stroke="${V.line}" stroke-width="1"/>` +
        `<rect x="42" y="38" width="52" height="64" rx="6" fill="${V.wash}"/>` +
        `<g transform="translate(68 70.7) scale(17.5)">` +
        `<path d="${FL}" fill="${V.paper}" stroke="${V.cobalt}" stroke-width="0.065"/>` +
        `<circle cx="0" cy="0" r="0.1" fill="${V.ochre}"/>` +
        `</g>` +
        `<path d="M108 46H132" stroke="${V.ochre}" stroke-width="1.5" stroke-linecap="round"/>` +
        `<path d="M108 62H154M108 74H148M108 86H136" stroke="${V.line}" stroke-width="1.5" stroke-linecap="round"/>` +
        regCross(156, 40, 2.5),
    ),
  );

  // 06 offline: 连不上机器 — two separated plates, 3-4 dashed link & dashed flower outline (header-rules §二.3)
  write(
    `${B}/empty/offline.svg`,
    wrap(
      `<rect x="28" y="38" width="54" height="64" rx="8" fill="${V.mist}" stroke="${V.line}" stroke-width="1"/>` +
        `<rect x="118" y="38" width="54" height="64" rx="8" fill="${V.paper}" stroke="${V.rule}" stroke-width="1" stroke-dasharray="3 3"/>` +
        `<g transform="translate(55 70.6) scale(14.5)"><path d="${FL}" fill="${V.wash}" stroke="${V.muted}" stroke-width="0.08"/></g>` +
        `<g transform="translate(145 70.6) scale(14.5)"><path d="${FL}" stroke="${V.muted}" stroke-width="0.085" stroke-dasharray="0.22 0.22"/></g>` +
        `<path d="M84 70H116" stroke="${V.muted}" stroke-width="1.25" stroke-dasharray="3 4" stroke-linecap="round"/>` +
        `<circle cx="82" cy="70" r="2" fill="${V.muted}"/>` +
        `<circle cx="118" cy="70" r="2" fill="${V.paper}" stroke="${V.muted}" stroke-width="1.2"/>`,
    ),
  );

  // 07 search-empty: 没有匹配结果 — ruled paper with blank Ochre-100 highlight strip & registration loupe
  write(
    `${B}/empty/search-empty.svg`,
    wrap(
      `<rect x="36" y="26" width="128" height="88" rx="10" fill="${V.paper}" stroke="${V.line}" stroke-width="1"/>` +
        `<path d="M52 46H144M52 94H124" stroke="${V.line}" stroke-width="1.5" stroke-linecap="round"/>` +
        `<rect x="52" y="63" width="64" height="14" rx="4" fill="${V.ochreWash}"/>` +
        `<circle cx="118" cy="70" r="20" fill="${V.paper}" fill-opacity="0.88" stroke="${V.cobalt}" stroke-width="1.4"/>` +
        `<path d="M118 47V52M118 88V93M95 70H100M136 70H141" stroke="${V.cobalt}" stroke-width="1.2" stroke-linecap="round"/>` +
        `<path d="M132.5 84.5L145 97" stroke="${V.cobalt}" stroke-width="1.6" stroke-linecap="round"/>`,
    ),
  );

  write(
    `${B}/empty/silan-empty.css`,
    `/* Theme variables for inline Silan empty-state SVGs (assets/silan/empty/*.svg) */
:root {
  --silan-empty-paper: #FFFFFF;
  --silan-empty-mist: #F7F7F7;
  --silan-empty-wash: #F0F6FF;
  --silan-empty-ochre-wash: #FCEAD0;
  --silan-empty-line: #E1E1E1;
  --silan-empty-rule: #CACACA;
  --silan-empty-muted: #9E9E9E;
  --silan-empty-ink: #1B1B1B;
  --silan-empty-cobalt: #2F5FA8;
  --silan-empty-ochre: #C8963E;
}

.dark,
[data-theme="dark"] {
  --silan-empty-paper: #1B1B1B;
  --silan-empty-mist: #242424;
  --silan-empty-wash: #1F2735;
  --silan-empty-ochre-wash: #583D07;
  --silan-empty-line: #2E2E2E;
  --silan-empty-rule: #424242;
  --silan-empty-muted: #7A7A7A;
  --silan-empty-ink: #F0F0F0;
  --silan-empty-cobalt: #95B9F1;
  --silan-empty-ochre: #C8963E;
}
`,
  );

  write(
    `${B}/empty/manifest.json`,
    JSON.stringify(
      {
        version: 1,
        style: "quiet-printmaking-plates",
        stylesheet: "silan-empty.css",
        items: [
          {
            id: "corner-calm",
            file: "corner-calm.svg",
            size: [520, 520],
            usageZh: "整页平静底花（要我的清空、她记得页首）",
            usageEn: "Full-page calm corner bloom",
          },
          {
            id: "inbox-clear",
            file: "inbox-clear.svg",
            size: [200, 140],
            usageZh: "「要我的」全部处理完毕",
            usageEn: "Inbox / Needs-you all clear",
          },
          {
            id: "no-bots",
            file: "no-bots.svg",
            size: [200, 140],
            usageZh: "还没有常驻或临时 Bot",
            usageEn: "No Bots recruited yet",
          },
          {
            id: "no-notes",
            file: "no-notes.svg",
            size: [200, 140],
            usageZh: "还没有笔记或项目档案",
            usageEn: "No notes yet",
          },
          {
            id: "no-memories",
            file: "no-memories.svg",
            size: [200, 140],
            usageZh: "「她记得」初始空白态",
            usageEn: "No memories recorded yet",
          },
          {
            id: "offline",
            file: "offline.svg",
            size: [200, 140],
            usageZh: "设备离线或连不上环境",
            usageEn: "Environment offline / unreachable",
          },
          {
            id: "search-empty",
            file: "search-empty.svg",
            size: [200, 140],
            usageZh: "搜索或筛选无匹配项",
            usageEn: "No search matches",
          },
        ],
      },
      null,
      2,
    ) + "\n",
  );

  return 7;
}
