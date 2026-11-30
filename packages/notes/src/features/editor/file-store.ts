import type { StoredFile } from "../../core/types.ts";
import type { PlatformClient } from "../../platform/client.ts";
import { unavailableFile } from "./file-pictures.ts";

export { isImageType } from "../../core/files.ts";

export const MAX_FILE_BYTES = 7.5 * 1024 * 1024;

export function refuseFiles(files: readonly File[]): string | null {
  return files.length ? "File uploads are unavailable in Notes." : null;
}

type Files = PlatformClient["files"];

export interface ShownFile {
  readonly url: string | null;
  readonly ready: Promise<string>;
  release(): void;
}

export function notShown(): ShownFile {
  const ready = Promise.reject<string>(unavailableFile());
  void ready.catch(() => undefined);
  return { url: null, ready, release() {} };
}

export function showFile(_files: Files, _file: StoredFile, _which?: "page" | "original") {
  return notShown();
}

export function peekFileUrl(_file: StoredFile, _which?: "page" | "original"): string | null {
  return null;
}

export function downloadFile(_files: Files, _file: StoredFile): Promise<void> {
  return Promise.reject(unavailableFile());
}

export const copyPicture = downloadFile;

export interface StagedFile {
  file: StoredFile;
  transfer(): Promise<StoredFile>;
}

export function stageFile(
  _files: Files,
  _source: File,
  _place: { pageId: string; owner: string; space?: string | undefined },
): Promise<StagedFile> {
  return Promise.reject(unavailableFile());
}

export function homeFile(
  _files: Files,
  _member: string,
  _file: StoredFile,
  _space: string | undefined,
  _holder: string,
  _settle: (copy: StoredFile) => void,
): void {}
