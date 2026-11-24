// Silan brand generator — regenerates every derived asset under assets/silan/
// Hand-authored inputs (never overwritten): icon/silan-icon{,-16,-small,-64}.svg, symbol/*.svg
import fs from "fs";
import "./src/color.mjs";
import { writeMasters } from "./src/typegen.mjs";
import { buildPlatform } from "./src/platform.mjs";
import { writeUsage } from "./src/usage.mjs";
import { writeMotion, writeStatus } from "./src/motion.mjs";
import { writeGraphics } from "./src/graphics.mjs";
import { writeEmpty } from "./src/empty.mjs";
import { writeTray } from "./src/tray.mjs";
import { writeTemplates } from "./src/templates.mjs";
import { renderPng, closeRaster } from "./src/render.mjs";

const t0 = Date.now();
writeMasters(); // must run before usage.mjs so clipPath ids stay stable
const log = await buildPlatform();
writeUsage();
await writeMotion();
log.push(`status: ${await writeStatus(renderPng)} svgs+pngs`);
log.push(`tray: ${await writeTray(renderPng)} svgs+pngs+icos`);
log.push(`graphics: ${writeGraphics()} svgs`);
log.push(`empty: ${writeEmpty()} svgs`);
for (const l of await writeTemplates()) log.push(`template ${l}`);
const opt = async (file, prefix, fn) => {
  const url = new URL(`./src/${file}`, import.meta.url);
  if (!fs.existsSync(url)) return;
  for (const l of await (await import(url))[fn]()) log.push(`${prefix} ${l}`);
};
await opt("keyvisuals.mjs", "kv", "writeKeyVisuals");
await opt("social.mjs", "social", "writeSocial");
log.push(...(await (await import("./src/handbook.mjs")).writeHandbook()).map((l) => `hb ${l}`));
await closeRaster();
for (const l of log) console.log(l);
console.log(`build ok in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
