import type { StoredFile } from "../core/types.ts";

export interface NoteFileUpload {
  /** The page the file is being placed on. */
  readonly pageId: string;
  readonly file: File;
  readonly owner: string;
  readonly space?: string | undefined;
  /** The picture's natural size, when it was read, so a placeholder can hold its shape. */
  readonly width?: number | undefined;
  readonly height?: number | undefined;
  /** Called with the fraction sent, 0..1, as the body moves. */
  readonly onProgress?: ((fraction: number) => void) | undefined;
  readonly signal?: AbortSignal | undefined;
}

/**
 * Where the editor puts files. A host wires this to its own transport —
 * the web client posts `/api/silan/notes/files` against the environment
 * the page belongs to. `null` leaves uploads disabled but rendering intact.
 */
export interface NoteFileStore {
  /** Sends the bytes; resolves to the committed `files/<id>` reference. */
  upload(input: NoteFileUpload): Promise<StoredFile>;
  /** The URL a `files/…` path is read from, or null when it cannot be made. */
  resolveUrl(path: string, which: "page" | "original"): string | null;
  /** The URL that saves `files/…` to disk, or null when it cannot be made. */
  downloadUrl(path: string): string | null;
}

export interface PlatformClient {
  readonly bootstrap: { readonly user: { readonly id: string; readonly displayName: string } };
  readonly files: NoteFileStore | null;
}

export function createPlatformClient(
  memberId: string,
  files: NoteFileStore | null = null,
): PlatformClient {
  return { files, bootstrap: { user: { id: memberId, displayName: memberId } } };
}
