// motion + status mark: port of the approved 013 recipes (/tmp/alice-brand/states/build.mjs)
// two plates (colour under white), both the whole flower clipped to the corner quadrant.
// SMIL timings converted 1:1 to CSS keyframes; only colours changed to the 纯白 system.
import { B, C, FC, FL, FL_SM, write } from "./common.mjs";

// flower scale per display-size bracket, exactly as 013 tile()
const S = { large: 0.4 * 1024, mid: 0.42 * 1024, small: 0.46 * 1024 };
// voice: whole flower centred on the tile (~64% of canvas width, like 013's phone panel)
const VS = (0.638 * 1024) / 1.9617;
const VC = [512, 512 + 0.04 * VS];
const QUAD = FC; // corner clip is the square 0..FC (flower centre sits on the corner)
const INSET = 1024 - QUAD; // css clip-path inset that equals the quadrant clip

// two-plate corner assembly (shared by mark.svg and the static status fallbacks)
const cornerQuadrant = ({
  d = FL,
  s = S.large,
  colourG = "",
  colourFill = C.ochre,
  whiteG = "",
} = {}) =>
  `<g clip-path="url(#silan-quadrant)"><g transform="translate(${FC} ${FC}) scale(${s})">` +
  `<g class="silan-plate-colour"${colourG}><path class="silan-flower-c" d="${d}" fill="${colourFill}"/></g>` +
  `<g class="silan-plate-white"${whiteG}><path class="silan-flower-w" d="${d}" fill="${C.white}" stroke="${C.white}" stroke-width=".004"/></g>` +
  `</g></g>`;

const voiceFlower = ({ d = FL } = {}) =>
  `<g class="silan-voice" display="none">` +
  `<g class="silan-plate-colour"><path class="silan-flower-c" d="${d}" fill="${C.ochre}"/></g>` +
  `<g class="silan-plate-white"><path class="silan-flower-w" d="${d}" fill="${C.white}" stroke="${C.white}" stroke-width=".004"/></g>` +
  `</g>`;

const DEFS =
  `<defs><clipPath id="silan-tile"><rect width="1024" height="1024" rx="225.28"/></clipPath>` +
  `<clipPath id="silan-quadrant"><rect width="${QUAD}" height="${QUAD}"/></clipPath></defs>`;

export const markSvg =
  `<svg xmlns="http://www.w3.org/2000/svg" class="silan-mark" width="1024" height="1024" viewBox="0 0 1024 1024" data-silan-state="idle" data-silan-voice="">` +
  DEFS +
  `<g clip-path="url(#silan-tile)"><rect class="silan-field" width="1024" height="1024" fill="${C.cobalt}"/>` +
  `<g class="silan-corner">${cornerQuadrant()}</g>` +
  voiceFlower() +
  `</g></svg>`;

// thinking orbit: 37 samples of r=.035 in flower-local units, 4.8s linear (013 think recipe)
const f4 = (v) => +v.toFixed(4) || 0;
const orbitStops = Array.from({ length: 37 }, (_, i) => {
  const t = (i / 36) * Math.PI * 2;
  const pct = +((i / 36) * 100).toFixed(2) || 0;
  return `${pct}%{transform:translate(${f4(0.035 * Math.cos(t))}px,${f4(0.035 * Math.sin(t))}px)}`;
});

// reduced-motion rule bodies, emitted twice: under the media query and under .silan-reduced
const reducedBody = (p) =>
  `${p}[data-silan-state] .silan-corner .silan-plate-colour,` +
  `${p}[data-silan-state] .silan-corner .silan-plate-white,` +
  `${p}[data-silan-voice] .silan-voice .silan-plate-colour,` +
  `${p}[data-silan-voice] .silan-voice .silan-plate-white{animation:none}` +
  `${p}[data-silan-state="thinking"] .silan-corner .silan-plate-colour,` +
  `${p}[data-silan-state="working"] .silan-corner .silan-plate-colour{transform:translate(.035px,.035px)}` +
  `${p}[data-silan-voice="speaking"] .silan-voice .silan-plate-colour,` +
  `${p}[data-silan-voice="speaking"] .silan-voice .silan-plate-white{transform:none}`;

export const motionCss = `/* Silan motion — port of the approved states recipes (013).
   Put class="silan-mark" on the svg, then drive it with:
     data-silan-state="idle|thinking|working|done|error|waiting"   (corner mark)
     data-silan-voice="entering|listening|speaking|exiting" (whole flower; wins over state;
     not shipping yet — kept for the future voice surface)
   Colour way in via custom properties on the svg or an ancestor:
     --silan-field  icon field colour        (default ${C.cobalt})
     --silan-fg     "white" plate colour     (default ${C.white}; use ${C.cobalt} on ink)
     --silan-accent colour plate colour     (default ${C.ochre})
   --silan-level (0–1): speech level for [data-silan-voice="speaking"]; the app sets it
   from the audio envelope. Colour plate expands up to +12%, white plate +3.6% (damped ×0.3).
   Transforms only — no filters. Rotation origin is the flower centre (local 0,0). */
.silan-field{fill:var(--silan-field,${C.cobalt})}
.silan-flower-c{fill:var(--silan-accent,${C.ochre})}
.silan-flower-w{fill:var(--silan-fg,${C.white});stroke:var(--silan-fg,${C.white})}
.silan-plate-colour,.silan-plate-white,.silan-voice{transform-origin:0px 0px}
.silan-corner{display:inline}
.silan-voice{display:none;transform:translate(${VC[0]}px,${VC[1].toFixed(2)}px) scale(${VS.toFixed(4)});clip-path:inset(0px)}
[data-silan-voice]:not([data-silan-voice=""]) .silan-corner{display:none}
[data-silan-voice]:not([data-silan-voice=""]) .silan-voice{display:inline}

/* idle: no animation at all — the default aligned pose */

/* thinking: white plate orbits r=.035 around the flower, colour plate stays → the
   misregistration direction rotates once per 4.8s; the flower itself does not rotate */
@keyframes silan-think-orbit{${orbitStops.join("")}}
[data-silan-state="thinking"] .silan-corner .silan-plate-white{animation:silan-think-orbit 4.8s linear infinite}

/* working: both plates rotate 0→72° (one petal) in 3s, sawtooth; colour plate lags
   2.82s of the 3s cycle (= 0.18s / 4.32°) so colour drags behind the petals */
@keyframes silan-work-rot{from{transform:rotate(0deg)}to{transform:rotate(72deg)}}
[data-silan-state="working"] .silan-corner .silan-plate-white{animation:silan-work-rot 3s linear infinite}
[data-silan-state="working"] .silan-corner .silan-plate-colour{animation:silan-work-rot 3s linear infinite;animation-delay:-2.82s}

/* done: plays once (3.4s). White 0→72° eased out over the first 60%, colour catches up
   from -8° by 68%; both hold at 72° = one petal = aligned with idle. fill forwards. */
@keyframes silan-done-white{0%{transform:rotate(0deg);animation-timing-function:cubic-bezier(.15,.7,.3,1)}60%{transform:rotate(72deg);animation-timing-function:linear}100%{transform:rotate(72deg)}}
@keyframes silan-done-colour{0%{transform:rotate(-8deg);animation-timing-function:cubic-bezier(.15,.7,.3,1)}68%{transform:rotate(72deg);animation-timing-function:linear}100%{transform:rotate(72deg)}}
[data-silan-state="done"] .silan-corner .silan-plate-white{animation:silan-done-white 3.4s 1 normal forwards}
[data-silan-state="done"] .silan-corner .silan-plate-colour{animation:silan-done-colour 3.4s 1 normal forwards}

/* error: static. Colour plate turns brick and sits at the reduced-motion offset;
   everything else is idle. Leaving error realigns instantly (no transition). */
[data-silan-state="error"] .silan-corner .silan-flower-c{fill:${C.brick600}}
[data-silan-state="error"] .silan-corner .silan-plate-colour{transform:translate(.035px,.035px)}

/* waiting: paused until approval — static, same under reduced motion. Colour plate
   stays ochre and aligned; the white plate steps back to 0.94 about the flower
   centre so an even ochre rim shows all the way round. 150ms ease-out on entry. */
[data-silan-state="waiting"] .silan-corner .silan-plate-white{transform:scale(.94);transition:transform .15s ease-out}

/* voice — the whole flower comes out of the corner (~1.1s each way, as 013) */
@keyframes silan-voice-in{from{transform:translate(${FC}px,${FC}px) scale(${S.large});clip-path:inset(0px ${INSET}px ${INSET}px 0px)}to{transform:translate(${VC[0]}px,${VC[1].toFixed(2)}px) scale(${VS.toFixed(4)});clip-path:inset(0px)}}
@keyframes silan-voice-out{from{transform:translate(${VC[0]}px,${VC[1].toFixed(2)}px) scale(${VS.toFixed(4)});clip-path:inset(0px)}to{transform:translate(${FC}px,${FC}px) scale(${S.large});clip-path:inset(0px ${INSET}px ${INSET}px 0px)}}
[data-silan-voice="entering"] .silan-voice{animation:silan-voice-in 1.12s cubic-bezier(.5,0,.1,1) both}
[data-silan-voice="exiting"] .silan-voice{animation:silan-voice-out 1.12s cubic-bezier(.5,0,.1,1) both}

/* listening: whole flower breathes 1→1.035→1 over 3.2s; colour plate runs 3s ahead
   in the cycle so the colour breathes at the flower's outer edge */
@keyframes silan-breathe{0%,100%{transform:scale(1)}50%{transform:scale(1.035)}}
[data-silan-voice="listening"] .silan-voice .silan-plate-white{animation:silan-breathe 3.2s cubic-bezier(.45,0,.55,1) infinite}
[data-silan-voice="listening"] .silan-voice .silan-plate-colour{animation:silan-breathe 3.2s cubic-bezier(.45,0,.55,1) -3s infinite}

/* speaking: expansion driven by --silan-level (0–1); colour +12%, white damped ×0.3 */
[data-silan-voice="speaking"] .silan-voice .silan-plate-colour{transform:scale(calc(1 + var(--silan-level,0) * .12));transition:transform .09s linear}
[data-silan-voice="speaking"] .silan-voice .silan-plate-white{transform:scale(calc(1 + var(--silan-level,0) * .036));transition:transform .09s linear}

/* reduced motion: no rotation, no orbit, no breathing. thinking/working keep a static
   misregistration — colour plate offset by the think recipe's max offset, bottom-right.
   done/idle aligned; error unchanged; voice stays centred with no motion. */
@media (prefers-reduced-motion: reduce){${reducedBody("")}}
${reducedBody(".silan-reduced")}
`;

// static fallbacks (B/status): same corner assembly, motion baked into attributes
const STATUS = {
  idle: { n: "静止", misreg: false, err: false },
  thinking: { n: "在想", misreg: true, err: false },
  working: { n: "做事", misreg: true, err: false },
  done: { n: "做完", misreg: false, err: false },
  error: { n: "出错", misreg: true, err: true },
  waiting: { n: "等你确认", misreg: false, err: false, wait: true },
};

const statusParts = (state, { d, s } = {}) => {
  const st = STATUS[state];
  const g = st.misreg || st.err ? ` transform="translate(0.035 0.035)"` : "";
  const w = st.wait ? ` transform="scale(0.94)"` : "";
  const fill = st.err ? C.brick600 : C.ochre;
  return { d, s, colourG: g, colourFill: fill, whiteG: w };
};

export const statusSvg = (state) => {
  const p = statusParts(state);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">` +
    DEFS +
    `<g clip-path="url(#silan-tile)"><rect width="1024" height="1024" fill="${C.cobalt}"/>` +
    cornerQuadrant(p) +
    `</g></svg>`
  );
};

// per-display-size svg for the status PNGs (013 px brackets: 64→mid/large path, 32→small path)
export const statusPngSvg = (state, { d, s }) => {
  const p = statusParts(state, { d, s });
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">` +
    DEFS +
    `<g clip-path="url(#silan-tile)"><rect width="1024" height="1024" fill="${C.cobalt}"/>` +
    cornerQuadrant(p) +
    `</g></svg>`
  );
};

export async function writeMotion() {
  write(`${B}/motion/silan-mark.svg`, markSvg);
  write(`${B}/motion/silan-motion.css`, motionCss);
}

export async function writeStatus(renderPng) {
  for (const state of Object.keys(STATUS)) {
    write(`${B}/status/silan-${state}.svg`, statusSvg(state));
    for (const px of [64, 32]) {
      const small = px <= 32;
      const svg = statusPngSvg(state, {
        d: small ? FL_SM : FL,
        s: small ? S.small : S.mid,
      });
      const { buf } = await renderPng(svg, px, px);
      write(`${B}/status/png/silan-${state}-${px}.png`, buf);
    }
  }
  return Object.keys(STATUS).length * 2;
}
