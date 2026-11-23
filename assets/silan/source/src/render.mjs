// SVG -> PNG via Playwright canvas pixels + a small PNG encoder (zlib, no deps)
// opaque=true writes a truecolour (no alpha) PNG; otherwise RGBA
import zlib from "zlib";
import { chromium } from "playwright";

let browser, page;
export async function raster() {
  if (!browser) {
    browser = await chromium.launch();
    page = await browser.newPage();
  }
  return page;
}
export async function closeRaster() {
  await browser?.close();
  browser = undefined;
  page = undefined;
}

const b64ToBuf = (b64) => Buffer.from(b64, "base64");

// render svg string at w x h px, return raw RGBA bytes
export async function pixels(svg, w, h) {
  const pg = await raster();
  await pg.setViewportSize({ width: w, height: h });
  const src = "data:image/svg+xml;base64," + Buffer.from(svg).toString("base64");
  await pg.setContent(
    `<body style="margin:0"><img src="${src}" width="${w}" height="${h}"></body>`,
  );
  const b64 = await pg.evaluate(
    async ({ w, h }) => {
      const img = document.querySelector("img");
      await img.decode();
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      const x = c.getContext("2d");
      x.drawImage(img, 0, 0, w, h);
      const d = x.getImageData(0, 0, w, h).data,
        CH = 32768;
      let s = "";
      for (let i = 0; i < d.length; i += CH)
        s += String.fromCharCode.apply(null, d.subarray(i, i + CH));
      return btoa(s);
    },
    { w, h },
  );
  return b64ToBuf(b64);
}

const CRC_T = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_T[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const t = Buffer.from(type),
    len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
  return Buffer.concat([len, t, data, crc]);
};

// rgba: Buffer of w*h*4 ; opaque -> colour type 2 (RGB), else 6 (RGBA)
export function encodePng(w, h, rgba, opaque = false) {
  const bpp = opaque ? 3 : 4,
    stride = w * bpp;
  const raw = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    const row = y * (stride + 1);
    raw[row] = 0;
    for (let x = 0; x < w; x++) {
      const s = (y * w + x) * 4,
        d = row + 1 + x * bpp;
      raw[d] = rgba[s];
      raw[d + 1] = rgba[s + 1];
      raw[d + 2] = rgba[s + 2];
      if (!opaque) raw[d + 3] = rgba[s + 3];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = opaque ? 2 : 6; // bit depth, colour type
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// render svg -> PNG buffer; returns {buf,w,h,opaque}
export async function renderPng(svg, w, h, opaque = false) {
  const rgba = await pixels(svg, w, h);
  return { buf: encodePng(w, h, rgba, opaque), w, h, opaque, rgba };
}

// render svg -> JPEG buffer via canvas.toDataURL (quality 0-1)
export async function renderJpeg(svg, w, h, quality = 0.88) {
  const pg = await raster();
  await pg.setViewportSize({ width: w, height: h });
  const src = "data:image/svg+xml;base64," + Buffer.from(svg).toString("base64");
  await pg.setContent(
    `<body style="margin:0"><img src="${src}" width="${w}" height="${h}"></body>`,
  );
  const b64 = await pg.evaluate(
    async ({ w, h, q }) => {
      const img = document.querySelector("img");
      await img.decode();
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      c.getContext("2d").drawImage(img, 0, 0, w, h);
      return c.toDataURL("image/jpeg", q).split(",")[1];
    },
    { w, h, q: quality },
  );
  return Buffer.from(b64, "base64");
}

// minimal PNG header read-back for verification (dims + colour type)
export function pngInfo(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error("not a png");
  return {
    w: buf.readUInt32BE(16),
    h: buf.readUInt32BE(20),
    bitDepth: buf[24],
    colorType: buf[25],
  };
}
export const alphaStats = (rgba) => {
  let transparent = 0,
    opaquePx = 0;
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i] < 255) transparent++;
    else opaquePx++;
  }
  return { transparent, opaquePx };
};
