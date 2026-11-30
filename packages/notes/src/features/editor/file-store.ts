import type { StoredFile } from "../../core/types.ts";
import { isImageType } from "../../core/files.ts";
import { createId } from "../../core/ids.ts";
import type { PlatformClient } from "../../platform/client.ts";
import { unavailableFile } from "./file-pictures.ts";

export { isImageType };

export const MAX_FILE_BYTES = 7.5 * 1024 * 1024;

type Files = PlatformClient["files"];

/** A staged file still being sent, or already sent but not yet re-read:
 *  its bytes stay on this machine, drawn from an object URL until the
 *  reference written into the page settles on `files/<id>`. */
interface StagedBytes {
  readonly url: string;
  readonly file: File;
  readonly pageId: string;
  readonly owner: string;
  readonly space?: string | undefined;
  readonly width?: number | undefined;
  readonly height?: number | undefined;
}

const stagedBytes = new Map<string, StagedBytes>();
const homing = new Set<string>();

const fileUrl = (path: string): string | null => stagedBytes.get(path)?.url ?? null;

export function refuseFiles(files: Files, picked: readonly File[]): string | null {
  if (!picked.length) return null;
  if (!files) return "File uploads are unavailable in Notes.";
  if (picked.some((file) => file.size > MAX_FILE_BYTES)) return "Each file can be at most 7.5 MB.";
  return null;
}

export interface ShownFile {
  readonly url: string | null;
  readonly ready: Promise<string>;
  release(): void;
}

const shown = (url: string): ShownFile => ({
  url,
  ready: Promise.resolve(url),
  release() {},
});

export function notShown(): ShownFile {
  const ready = Promise.reject<string>(unavailableFile());
  void ready.catch(() => undefined);
  return { url: null, ready, release() {} };
}

export function showFile(files: Files, file: StoredFile, which: "page" | "original" = "page") {
  const path = which === "page" ? (file.preview ?? file.path) : file.path;
  const local = fileUrl(path) ?? fileUrl(file.path);
  if (local) return shown(local);
  const url = files?.resolveUrl(path, which) ?? null;
  return url ? shown(url) : notShown();
}

/** The URL a file paints from right now — only its local bytes qualify,
 *  so a stored path never peeks a URL the caller's store cannot mint. */
export function peekFileUrl(file: StoredFile, which: "page" | "original" = "page"): string | null {
  const path = which === "page" ? (file.preview ?? file.path) : file.path;
  return fileUrl(path) ?? fileUrl(file.path);
}

export async function downloadFile(files: Files, file: StoredFile): Promise<void> {
  const url = fileUrl(file.path) ?? files?.downloadUrl(file.path);
  if (!url) throw unavailableFile();
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = file.name || "file";
  anchor.rel = "noopener";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
}

export async function copyPicture(files: Files, file: StoredFile): Promise<void> {
  const url = fileUrl(file.path) ?? files?.resolveUrl(file.path, "original");
  if (!url) throw unavailableFile();
  if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write)
    return downloadFile(files, file);
  const staged = stagedBytes.get(file.path);
  const blob = staged
    ? staged.file
    : await new Promise<Blob>((resolveBlob, rejectBlob) => {
        const request = new XMLHttpRequest();
        request.open("GET", url);
        request.responseType = "blob";
        request.onload = () =>
          request.status >= 200 && request.status < 300
            ? resolveBlob(request.response as Blob)
            : rejectBlob(new Error("Could not read that picture"));
        request.onerror = () => rejectBlob(new Error("Could not read that picture"));
        request.send();
      });
  await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })]);
}

export interface StagedFile {
  file: StoredFile;
  transfer(onProgress?: (fraction: number) => void, signal?: AbortSignal): Promise<StoredFile>;
}

const readImageSize = (url: string): Promise<{ width?: number; height?: number }> =>
  new Promise((resolve) => {
    const image = new Image();
    image.onload = () =>
      resolve({
        ...(image.naturalWidth > 0 ? { width: image.naturalWidth } : {}),
        ...(image.naturalHeight > 0 ? { height: image.naturalHeight } : {}),
      });
    image.onerror = () => resolve({});
    image.src = url;
  });

/** Keeps the settled reference renderable from the bytes still here, and
 *  points `preview` at the file itself so the page rendition is the thing
 *  the server stored — there are no derived sizes to ask for. */
const settled = (path: string, staged: StagedBytes, stored: StoredFile): StoredFile => {
  stagedBytes.delete(path);
  stagedBytes.set(stored.path, staged);
  return { ...stored, preview: stored.path };
};

export async function stageFile(
  files: Files,
  source: File,
  place: { pageId: string; owner: string; space?: string | undefined },
): Promise<StagedFile> {
  if (!files) throw unavailableFile();
  if (source.size > MAX_FILE_BYTES) throw new Error("Each file can be at most 7.5 MB.");
  // `files/staged/<id>` keeps the page writable and normalized now, but the
  // inner `/` keeps it out of `silanNoteFileIdFromPath`, so the server never
  // counts it against a file that does not exist yet.
  const path = `files/staged/${createId("file")}`;
  const url = URL.createObjectURL(source);
  const size = isImageType(source.type) ? await readImageSize(url) : {};
  const staged: StagedBytes = {
    url,
    file: source,
    pageId: place.pageId,
    owner: place.owner,
    ...(place.space ? { space: place.space } : {}),
    ...size,
  };
  stagedBytes.set(path, staged);
  const file: StoredFile = {
    path,
    owner: place.owner,
    ...(place.space ? { space: place.space } : {}),
    name: source.name || "file",
    size: source.size,
    type: source.type || "application/octet-stream",
    ...size,
  };
  return {
    file,
    async transfer(onProgress, signal) {
      const stored = await files.upload({
        pageId: staged.pageId,
        file: staged.file,
        owner: staged.owner,
        space: staged.space,
        width: staged.width,
        height: staged.height,
        onProgress,
        signal,
      });
      return settled(path, staged, stored);
    },
  };
}

/**
 * Every reference is checked once it is drawn: a `files/<id>` path is already
 * homed on the environment and reachable as-is. A `files/staged-…` path whose
 * bytes are still on this machine — an upload the page was saved through —
 * is sent again, and `settle` swaps the reference for the committed one.
 */
export function homeFile(
  files: Files,
  member: string,
  file: StoredFile,
  space: string | undefined,
  _holder: string,
  settle: (copy: StoredFile) => void,
): void {
  if (!files) return;
  const staged = stagedBytes.get(file.path);
  if (!staged || homing.has(file.path)) return;
  homing.add(file.path);
  void files
    .upload({
      pageId: staged.pageId,
      file: staged.file,
      owner: member || staged.owner,
      space: space ?? staged.space,
      width: staged.width,
      height: staged.height,
    })
    .then((stored) => {
      if (stagedBytes.has(file.path)) settle(settled(file.path, staged, stored));
    })
    .catch(() => undefined)
    .finally(() => homing.delete(file.path));
}
