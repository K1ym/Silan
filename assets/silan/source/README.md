# Silan brand source

Regenerates every derived asset under `assets/silan/`. Hand-authored inputs (never overwritten):
`icon/silan-icon{,-16,-small,-64}.svg` and `symbol/*.svg`. Generated: `wordmark/`, `lockup/`,
`icon/channels/`, `icon/{-ink,-mist}`, `icon/png/`, `color/`, `platform/` (incl. `app-icon.icon`
projects and DMG backgrounds), `usage/`, `motion/`, `status/`, `tray/`, `graphics/`, `empty/`,
`templates/`, `guidelines/`.

Fonts: Outfit 400/500 (`fonts/OFL-Outfit.txt`), Noto Sans SC 400/500 and IBM Plex Mono 400
(`fonts/OFL-IBMPlex.txt`), all SIL OFL 1.1. Pinned deps in `package.json` (not a pnpm
workspace member). All PNGs are rendered from SVG with Playwright.

```sh
cd assets/silan/source
npm install
npx playwright install chromium
npm run build
cd ../../.. && vp fmt assets/silan
```

Notes: `platform/*/app-icon.icon/` is **UNVERIFIED** (needs a Mac to open/export);
`macos-1024.png` is our approximation of the pre-Tahoe icon — the official path is Icon Composer
on a Mac. `ios-1024.png` and `web-apple-touch-180.png` are opaque; other PNGs keep alpha.
