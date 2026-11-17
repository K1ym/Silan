# Notes

Notes is an official Terminus app: pages, blocks and databases that people write and share.

```sh
npm install
npm run dev
```

`npm run dev` is `terminus dev`: the `terminus` CLI, which must be on the `PATH`, runs Notes' own Vite and serves its pages with hot reload, at the address it prints for each person. It starts again when `schema.ts`, `terminus.json` or a migration changes, and reloads the pages. Its flags pass through npm (`npm run dev -- --members ada,grace`), and `terminus dev --build` builds Notes as `terminus push` does and serves the build instead.

## Fonts

Notes ships no font files and declares no fonts service. It is set in Terminus's system fonts, which the host writes into every page, through their variables: `--terminus-font-body` for the app and Default pages, `--terminus-font-serif` for Serif pages, `--terminus-font-code` for Mono pages and code, and the italic variables for Chinese in an italic run.

The Chinese families are large, so `src/platform/fonts.ts` loads each with `fonts.load()` only when a page needs it: Terminus Serif CJK for a Serif page, and for Chinese in italics Terminus Kai then Terminus WenKai on a Serif page, Terminus WenKai on a Default one. A family that does not load leaves the stack's next face.
