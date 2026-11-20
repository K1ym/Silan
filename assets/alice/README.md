# Alice brand assets

Masters for Alice's mark. Every SVG is outlined, so nothing depends on installed fonts.

## Colors

| Name   | Hex       | Role                                     |
| ------ | --------- | ---------------------------------------- |
| Cobalt | `#2F5FA8` | Brand color: icon field, flower          |
| Paper  | `#F2EEE6` | Warm background, type on Ink             |
| White  | `#FBFAF7` | Light background, mark on Cobalt         |
| Ink    | `#1C1B19` | Type, dark background                    |
| Ochre  | `#C8963E` | The only warm accent; never carries text |

## Type

The wordmark is set in [Outfit](https://fonts.google.com/specimen/Outfit) (SIL OFL 1.1).

- `Alice`: weight 400, tracking 0.
- `ALICE`: weight 500, tracking +0.12em.
- Lowercase `alice` is not used. Neither is italic.

## Files

- `icon/`: app icon. `alice-icon.svg` is the master; `-ink` and `-paper` are background variants;
  `-small`, `-16`, and `-64` are tuned for small sizes. `png/` holds 16–1024px renders.
- `symbol/`: the forget-me-not alone, plus the quarter flower used in corners.
- `wordmark/`: `Alice` with a plain i, a full-flower i, or a quarter-flower i; `-working` animates
  the flower; `-caps` is `ALICE`. `-on-cobalt` and `-on-ink` include their background and padding.
- `lockup/`: icon plus wordmark.

## Rules

- In a lockup, the icon is 1.35× the cap height (1.6× with `ALICE`), its bottom edge sits on the
  baseline, and the gap is 0.32× the icon.
- The flower appears once per composition. With the icon, the i stays plain. A wordmark on its own
  takes the full flower by default, or the quarter flower where a corner flower is already part of
  the layout.
- While Alice is working, the flower in the i rotates (one petal step, 72°, every 3s), matching the
  icon's working motion.
