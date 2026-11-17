/* A picture of a file that is not one — a video's frame, a PDF's first page
   — made by the browser that uploads it, as a picture's smaller copy is: the
   platform stores bytes and draws nothing (spec/notes-galleries, line 4). A
   gallery's card shows it. A file this browser cannot read has none, and its
   card shows the file's mark instead. */

/** The picture's longest edge: a card at twice its size, on a dense screen. */
const EDGE = 960;
/** How long a video may take to give its first frames. */
const VIDEO_WAIT_MS = 10_000;

/** The canvas bytes as WebP — or, in a browser that cannot encode it
 *  (Safari), a JPEG, never a PNG many times larger. */
async function encode(canvas: HTMLCanvasElement): Promise<Blob | null> {
  const as = (type: string) => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.82));
  const webp = await as("image/webp");
  return webp?.type === "image/webp" ? webp : as("image/jpeg");
}

/** A canvas holding `width` by `height` at no more than EDGE on its longer side. */
function canvasFor(width: number, height: number): HTMLCanvasElement {
  const scale = Math.min(1, EDGE / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  return canvas;
}

function next(target: EventTarget, name: string, ms: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      target.removeEventListener(name, done);
      reject(new Error(`no ${name}`));
    }, ms);
    const done = () => {
      window.clearTimeout(timer);
      resolve();
    };
    target.addEventListener(name, done, { once: true });
  });
}

/** A video's frame a moment in — past a fade from black — or its first. */
export async function videoPicture(bytes: Blob): Promise<Blob | null> {
  const url = URL.createObjectURL(bytes);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  try {
    const loaded = next(video, "loadeddata", VIDEO_WAIT_MS);
    video.src = url;
    await loaded;
    // A recording's length can be unknown (Infinity) until it is read through.
    const at = Number.isFinite(video.duration) ? Math.min(1, video.duration / 4) : 0;
    if (at > 0) {
      const seeked = next(video, "seeked", VIDEO_WAIT_MS);
      video.currentTime = at;
      await seeked;
    }
    if (!video.videoWidth || !video.videoHeight) return null;
    const canvas = canvasFor(video.videoWidth, video.videoHeight);
    canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
    return await encode(canvas);
  } catch {
    return null;
  } finally {
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}

/** A PDF's first page, drawn by PDF.js — loaded only when a PDF is. */
export async function pdfPicture(bytes: Blob): Promise<Blob | null> {
  try {
    const [pdfjs, worker] = await Promise.all([import("pdfjs-dist"), import("pdfjs-dist/build/pdf.worker.min.mjs?url")]);
    pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
    const loading = pdfjs.getDocument({ data: new Uint8Array(await bytes.arrayBuffer()) });
    try {
      const page = await (await loading.promise).getPage(1);
      const whole = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: EDGE / Math.max(whole.width, whole.height) });
      const canvas = canvasFor(viewport.width, viewport.height);
      // A page is paper: white behind what it draws.
      const context = canvas.getContext("2d");
      if (context) {
        context.fillStyle = "#fff";
        context.fillRect(0, 0, canvas.width, canvas.height);
      }
      await page.render({ canvas, viewport }).promise;
      return await encode(canvas);
    } finally {
      await loading.destroy();
    }
  } catch {
    return null;
  }
}
