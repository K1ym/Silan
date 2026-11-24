# Silan brand assets

Masters for Silan's mark. Every SVG is outlined, so nothing depends on installed fonts.

## Concept

Silan was renamed from Alice in November 2026. "暂且这么叫你" ("as I will call you for now")
still holds: the name is provisional on both sides.

> Silan 与你维持值得延续的理解、经历和事情。她的记忆承接过去，判断回应当下，行动参与未来。
> (Silan keeps the understanding, experiences, and work with you that are worth continuing. Her
> memory carries the past, her judgement answers the present, her actions take part in the future.)

- The forget-me-not is memory.
- Cut and left in the corner, a quarter of it shows: while you work, she is at the edge, not the
  centre.
- Two plates, aligned at rest; colour shows only when she acts.

The full handbook is `guidelines/silan-brand-guidelines.html` (and `.pdf`).

## Colors

| Name   | Hex       | Role                                     |
| ------ | --------- | ---------------------------------------- |
| Cobalt | `#2F5FA8` | Brand color: icon field, flower          |
| White  | `#FFFFFF` | The central color: canvas, the flower    |
| Mist   | `#F7F7F7` | Sidebar, secondary backgrounds           |
| Ink    | `#1B1B1B` | Type, dark background                    |
| Ochre  | `#C8963E` | The only warm accent; never carries text |

Each color anchors a scale (`neutral`, `cobalt`, `ochre`, plus status `brick` and `moss`), built in
OKLCH with a fixed hue per scale. The neutrals have no chroma at all: White to Ink is pure gray,
neither warm nor cool.

- Cobalt is the only brand color: icon field, flower, primary actions, focus, links. At most one
  large cobalt area per composition.
- Ochre decorates and signals: misregistration, warning icons, search matches. Ochre 400 never
  carries text (2.66:1 on White). Warning text uses Ochre 700 in light mode and Ochre 300 in dark.
- Dark mode sits on Ink (Neutral 900), not black. Cobalt becomes Cobalt 300 for text and focus; the
  icon field stays Cobalt.
- Status colors appear only on status: Brick for errors, Moss for success, Cobalt for updates and
  info, Ochre for warnings.
- The flower's natural colors (two petal blues, yellow heart, white eye) are for illustration only,
  never for UI.

## Voice

Taglines: **Silan 暂且这么叫你** / _Silan, as I will call you for now._ For launch: _Almost here —
with memory, light, and purpose._

Interface copy and Silan's own words are different things. The interface states facts only: no "I
suggest" or "you should". In conversation, Silan can hold a view, give her reasons, and change her
mind. Her natural voice is still under discussion and is not frozen into a template. The settled
floor:

- She says 我 and calls the user 你. In English, I and you.
- She never invents shared history, actions she didn't take, physical feelings, or that she has
  been thinking about the user.
- Asked sincerely, she doesn't deny being an AI.
- No catchphrases, staged pauses, coyness, or poetic sign-offs to imitate naturalness.

Status words, matching the mark's states:

| State    | 中文     | English       |
| -------- | -------- | ------------- |
| thinking | 在想     | Thinking      |
| working  | 在做     | Working       |
| waiting  | 等你确认 | Needs your OK |
| done     | 做完了   | Done          |
| error    | 没做成   | Didn't work   |

This is guidance. Product strings still go through i18n and ship in every locale.

## Type

The wordmark is set in [Outfit](https://fonts.google.com/specimen/Outfit) (SIL OFL 1.1).

- `Silan`: weight 400, tracking 0.
- `SILAN`: weight 500, tracking +0.12em.
- Lowercase `silan` is not used. Neither is italic.

Brand materials (templates, marketing, posters):

| Use                   | Font                 | Size / weight (at 1x)              |
| --------------------- | -------------------- | ---------------------------------- |
| Display               | Outfit               | 96 / 500                           |
| Headline              | Outfit, Noto Sans SC | 64 / 500, then 40 / 500            |
| Body                  | Outfit, Noto Sans SC | 24 / 400, line height 1.4 (zh 1.6) |
| Caption               | Outfit, Noto Sans SC | 16 / 400, Mute                     |
| Labels, codes, values | IBM Plex Mono        | 12 / 400, tracking +0.12em         |

The product UI keeps T3's system font stack (`--font-sans`, `--font-mono`) for all body copy, CJK
text, chat messages, notes body, and workbench views (editor, diff, terminal; no CJK webfonts are
bundled, and standard aligned numbers use `tabular-nums`). Silan's own pages (Onboarding, Memory,
Inbox, Bot, Group, Project, and unified Settings stats) load `fonts/silan-fonts.css` (~46 KB
self-hosted Latin + numeric subsets): `--font-silan-display` (`Outfit` 400–500 with `--font-sans`
fallback) for page headings, counts, and dates; `--font-silan-mono` (`IBM Plex Mono` 400 only with
`--font-mono` fallback; never bolded at 500/600) for `12px` metadata tags, counts, and short codes.

## Visual style

- Quiet evidence: every emphasis must map to a fact (a time, a source, who said it, whether it was
  pointed out), never to "this matters more". The interface doesn't judge for the user: no scores,
  stars, confidence rings, relevance ranking, pinned recommendations, right/wrong colouring, or
  celebration animations. Conflicting accounts sit side by side.
- Five type sizes (12, 14, 16, 20, 28), two weights (400, 500), a 4px spacing unit (4–64), body text
  at most 720px wide.
- Radii: 6px small controls and tags, 8px buttons and inputs, 12px cards, panels and popovers; the
  icon is a 22% squircle; circles only for avatars.
- 1px lines: Neutral 200 dividers and Neutral 300 input borders (Neutral 800 and 700 in dark).
  Depth comes from White against Mist, not from shadows.
- One shadow level, for floating layers only: `0 8px 24px rgba(27,27,27,.08), 0 0 0 1px
  rgba(27,27,27,.06)` (dark: `0 8px 24px rgba(0,0,0,.4), 0 0 0 1px rgba(255,255,255,.06)`).
- Interface motion is a 100–150ms ease-out fade; loading is one line of still text, no skeletons.
  The mark is the only exception, and it moves only while Silan works.
- Interface icons stay with the product's libraries (lucide on web, tabler on mobile), line style,
  16/20/24px.
- Generated images carry no text; type is set on top. No real people's likenesses, no other
  brands' marks.

## Usage

- Clear space: a quarter of the icon's width around the icon; one cap height (H) around the
  wordmark and lockups. See `usage/clearspace.svg`.
- Minimum sizes: the icon uses `-16` up to 20px, `-small` from 21 to 47px, `-64` from 48 to 95px,
  and the master from 96px. The wordmark's cap height stays at 8px or more; the flower i needs
  16px, below that use the plain i.
- Backgrounds: ink wordmark and cobalt icon on White or Mist; white wordmark on Ink; white wordmark
  and the white-field icon on Cobalt. Never on Ochre or on busy photos.
- In a lockup, the icon is 1.35× the cap height (1.6× with `SILAN`), its bottom edge sits on the
  baseline, and the gap is 0.32× the icon.
- The flower appears once per composition. With the icon, the i stays plain. A wordmark on its own
  takes the full flower by default, or the quarter flower where a corner flower is already part of
  the layout. Intentional product exception: the sidebar letterhead pairs a top-right generative
  line-drawn flower (encoding active item counts; idle/error grays snap to Neutral 300 `#CACACA`,
  Neutral 700 `#424242`, Neutral 400 `#9E9E9E`) with the solid corner plate in the `此刻` block
  below, using distinct line vs. plate renderings.
- A corner flower sits with its centre on one corner, radius 0.42× the short side, bottom-right by
  default, one corner per composition.
- `usage/misuse.svg` shows what not to do.

## Motion

The mark is two plates: a colour plate under the white flower. Aligned, the mark is two colours;
offset, a line of colour shows. `motion/silan-mark.svg` with `motion/silan-motion.css` implements the
states through `data-silan-state` on the svg:

| State    | Motion                                                                                             |
| -------- | -------------------------------------------------------------------------------------------------- |
| idle     | None. No animation runs.                                                                           |
| thinking | The white plate circles the colour plate, 4.8s, linear, repeating.                                 |
| working  | The petals turn one step (72°) every 3s; the ochre plate trails 0.18s.                             |
| done     | Slows down and stops one petal on, plates aligned. 3.4s, plays once.                               |
| error    | Static. The colour plate turns Brick and stays offset.                                             |
| waiting  | Static. The white flower steps back a little so an even ochre rim shows: paused until you approve. |

Voice mode is not shipping yet. (`data-silan-voice`) brings the whole flower out of the corner (1.12s), breathes while
listening, and swells with `--silan-level` (0–1) while speaking. Motion uses transforms only and runs
only while a state needs it. Under `prefers-reduced-motion` nothing turns or circles: thinking and
working show a static offset instead. `status/` has static frames for places without CSS motion.

## Channels and platforms

- prod: Cobalt field, white flower. nightly: Ink field, Cobalt 300 flower. dev: White field with a
  blueprint grid and the cut lines extended, Cobalt flower.
- `icon/channels/<channel>/` holds the rounded, tuned, and full-bleed masters. `platform/<channel>/`
  holds the files each surface needs, named after T3's own (`ios-1024.png`, `macos-1024.png`,
  `universal-1024.png`, `windows.ico`, web favicons and manifest icons, Android adaptive, monochrome,
  notification and splash icons, and an Icon Composer project), plus DMG backgrounds.
- Android masks icons to circles and squircles, which would cut off the corner, so Android uses the
  whole flower centred. Circular avatars do the same (`templates/avatar-*`).

## Files

- `icon/`: app icon. `silan-icon.svg` is the master; `-ink` and `-mist` are background variants;
  `-small`, `-16`, and `-64` are tuned for small sizes. `png/` holds 16–1024px renders.
  `channels/` has the dev, nightly, and prod versions.
- `symbol/`: the forget-me-not alone, plus the quarter flower used in corners.
- `wordmark/`: `Silan` with a plain i, a full-flower i, or a quarter-flower i; `-working` animates
  the flower; `-caps` is `SILAN`. `-on-cobalt` and `-on-ink` include their background and padding.
- `lockup/`: icon plus wordmark.
- `color/`: `tokens.css` (brand, flower, and scale variables), `palette.json` (the same values with
  OKLCH), `silan-theme.json` (the product theme, light and dark, in the T3 theme palette format), and
  `contrast.json` (the WCAG audit of every text and status pair in that theme).
- `motion/`, `status/`, `tray/`: the animated mark, its static frames, and desktop system tray /
  macOS monochrome menu bar `*Template` icons (`18px`/`36px` + cross-platform status PNGs and `.ico`).
- `graphics/`, `empty/`: the flower in its three renderings (natural, mono, line), the flower
  pattern tile, the corner template, and 7 quiet printmaking empty-state SVGs (`silan-empty.css`).
- `fonts/`: self-hosted Latin + numeric `.woff2` subsets (`Outfit` 400–500, `IBM Plex Mono` 400,
  ~46 KB total) and `silan-fonts.css` for Silan page display headings and mono tags.
- `templates/`: share cards (light, dark), avatars, poster, and slide cover, as SVG with embedded
  fonts and rendered PNG.
- `avatars/`: 24 paper-and-ink woodblock Bot companion avatars (8 built-in roles + 16 reserve
  presets in 24px/84px 4× WebP) and `manifest.json` with 5-state ring geometry.
- `avatar-composer/`: 5-layer three-quarter right-facing woodblock Bot avatar composer sprites
  (`parts/*.webp`, 57 1:1 pixel-registered layers) and `manifest.json` for `mod:` avatar seeds.
- `platform/`: per-channel platform files and DMG backgrounds.
- `usage/`: clear space and misuse sheets.
- `guidelines/`: the brand handbook, HTML and PDF.
- `source/`: the generator. Everything except `icon/silan-icon{,-16,-small,-64}.svg`, `symbol/`,
  `fonts/*.woff2`, `avatars/`, and `avatar-composer/` is built from it; see `source/README.md`. After rebuilding assets from `assets/silan/source/`, run `vp run silan:assets:sync` from the repository root to sync all derived copies across the workspace (`vp run silan:assets:check` verifies they match).
