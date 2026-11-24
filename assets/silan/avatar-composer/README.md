# Silan Bot avatar composer sprites

Pre-registered 5-layer three-quarter right-facing woodblock sprites (`216 × 288` RGBA WebP, 57 files, 327 KB total) for `SilanBotAvatar.seed` values prefixed with `mod:`. Non-`mod:` seeds resolve against the static pre-rendered avatars in `../avatars/`.

## Seed format

`mod:<b00..b08>-<c01..c08>-<h00..h08>-<f01..f08>-<g00..g08>` (23 chars, e.g. `mod:b00-c01-h01-f01-g01`).

- `b` (`b00`..`b08`): back hair silhouette (`b00` = none).
- `c` (`c01`..`c08`): 3/4 collar and garment shoulders.
- `h` (`h00`..`h08`): 3/4 front hair or cap (`h00` = open forehead along `b`'s crown hairline).
- `f` (`f01`..`f08`): `#FFFFFF` 3/4 face, single left ear, angled neck, and right-gazing vertical capsule-dot eyes.
- `g` (`g00`..`g08`): 3/4 eyewear and single left-ear cobalt stud (`g00` = none; no facial hair).

Valid combinations enforce two invariants (`manifest.json#invariants`):

1. `b === "b00"` cannot pair with `h === "h00"` (fallback `h = "h01"`).
2. Hats `h05` / `h08` cannot pair with top buns `b01` / `b02` / `b03` (fallback `b = "b00"`).

## Deterministic Z-stack (`216 × 288`)

Draw each layer at `(0, 0)` on a `216 × 288` buffer in strictly ascending Z order:

1. `z = 10`: `parts/{b}.webp` when `b !== "b00"`
2. `z = 20`: `parts/{f}.webp` (neck + base head, sits under collar)
3. `z = 30`: `parts/{c}.webp` (collar + shoulders)
4. `z = 35`: `parts/b06-front.webp` when `b === "b06"` (front shoulder braid tail over collar)
5. `z = 40`: `parts/{f}-head.webp` (100% opaque `#FFFFFF` 3/4 face + left ear + eyes, masking back hair)
6. `z = 44`: `parts/{b}-crown.webp` when `b !== "b00" && h === "h00"` (natural 3/4 crown hairline)
7. `z = 48`: `parts/{g}.webp` when `g !== "g00"` (eyewear temple arm tucks under front-hair sideburn)
8. `z = 55`: `parts/{h}.webp` when `h !== "h00"` (front hair / headwear, cleared above eye line)

## Circular crop (`84px` detail & `24px` compact)

Fill the output square with `#FFFFFF` first, then crop around `centerX = 98` (`isTall = b === "b02" || b === "b03"`):

- **`84px` (`lg`, render at `168×168` 2×)**: `side = 210`, `sx = -7`, `sy = isTall ? 12 : 28`.
- **`24px` (`sm`, render at `96×96` 4×)**: `side = 174`, `sx = 11`, `sy = isTall ? 8 : 26`.

Wrap inside the shared circular clip and 5-state ring geometry defined in `../avatars/manifest.json`.
