import { useAtomValue } from "@effect/atom-react";
import {
  type DeviceHubAccess,
  resolveDeviceHubAccess,
  withDeviceHubQuery,
} from "@t3tools/client-runtime/state/deviceHubAccess";
import { type EnvironmentId, silanNoteFileIdFromPath } from "@t3tools/contracts";
import type { StoredFile } from "@t3tools/notes/core/types";
import type { NoteFileStore, NoteFileUpload } from "@t3tools/notes/platform/client";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentSession } from "./session";

/** The routes SilanNoteFiles serves; `resolveDeviceHubAccess` joins them onto
 *  the environment's own HTTP base, so local, remote and tunnel connections
 *  each reach the server that owns the page. */
const NOTE_FILES_BASE_PATH = "/api/silan/notes/files";

const noteFilesAccessAtom = Atom.family((environmentId: EnvironmentId) =>
  connectionAtomRuntime
    .atom((get) => {
      const prepared = Option.getOrNull(
        get(environmentSession.preparedConnectionValueAtom(environmentId)),
      );
      if (prepared === null) return Effect.never;
      return resolveDeviceHubAccess({ prepared, hubBasePath: NOTE_FILES_BASE_PATH });
    })
    .pipe(Atom.setIdleTTL(60_000), Atom.withLabel(`note-files-access:${environmentId}`)),
);

const EMPTY_ACCESS_ATOM = Atom.make(AsyncResult.initial<DeviceHubAccess, never>()).pipe(
  Atom.withLabel("note-files-access:empty"),
);

const storedFileUrl = (
  access: DeviceHubAccess,
  path: string,
  extra?: Readonly<Record<string, string>>,
): string | null => {
  const fileId = silanNoteFileIdFromPath(path);
  if (!fileId) return null;
  const url = `${access.httpBase}/${fileId}${extra ? `?${new URLSearchParams(extra)}` : ""}`;
  return withDeviceHubQuery(url, access);
};

interface UploadReceipt {
  readonly file: {
    readonly path: string;
    readonly fileName: string;
    readonly mimeType: string;
    readonly byteLength: number;
    readonly width?: number;
    readonly height?: number;
  };
}

const toStoredFile = (
  receipt: UploadReceipt,
  owner: string,
  space: string | undefined,
): StoredFile => ({
  path: receipt.file.path,
  owner,
  ...(space ? { space } : {}),
  name: receipt.file.fileName,
  size: receipt.file.byteLength,
  type: receipt.file.mimeType,
  ...(receipt.file.width && receipt.file.height
    ? { width: receipt.file.width, height: receipt.file.height }
    : {}),
});

/** `fetch` cannot report upload progress, so the bytes move over XHR. Cookie
 *  environments answer same-origin with their session; bearer and DPoP ones
 *  take the minted `wsTicket` the way the `/ws` upgrade does. */
const uploadNoteFile = (access: DeviceHubAccess, input: NoteFileUpload): Promise<StoredFile> =>
  new Promise<StoredFile>((resolve, reject) => {
    if (input.signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const url = new URL(access.httpBase, window.location.href);
    url.searchParams.set("objectId", input.pageId);
    url.searchParams.set("name", input.file.name || "file");
    url.searchParams.set("mimeType", input.file.type || "application/octet-stream");
    if (input.width !== undefined) url.searchParams.set("width", String(input.width));
    if (input.height !== undefined) url.searchParams.set("height", String(input.height));
    for (const [key, value] of Object.entries(access.query)) url.searchParams.set(key, value);
    const request = new XMLHttpRequest();
    request.open("POST", url.toString());
    request.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) input.onProgress?.(event.loaded / event.total);
    };
    request.onload = () => {
      if (request.status >= 200 && request.status < 300) {
        try {
          resolve(
            toStoredFile(
              JSON.parse(request.responseText) as UploadReceipt,
              input.owner,
              input.space,
            ),
          );
        } catch (error) {
          reject(error instanceof Error ? error : new Error("Could not read the upload receipt"));
        }
        return;
      }
      reject(new Error(`Note file upload failed with status ${request.status}`));
    };
    request.onerror = () => reject(new Error("Note file upload failed"));
    request.onabort = () => reject(new DOMException("Aborted", "AbortError"));
    input.signal?.addEventListener("abort", () => request.abort(), { once: true });
    request.send(input.file);
  });

function createNoteFileStore(access: DeviceHubAccess): NoteFileStore {
  return {
    upload: (input) => uploadNoteFile(access, input),
    resolveUrl: (path, _which) => storedFileUrl(access, path),
    downloadUrl: (path) => storedFileUrl(access, path, { download: "1" }),
  };
}

/** The file store for the notes editor of one environment, or null until its
 *  connection (and, when needed, media ticket) is ready. */
export function useNoteFileStore(environmentId: EnvironmentId | null): NoteFileStore | null {
  const result = useAtomValue(
    environmentId === null ? EMPTY_ACCESS_ATOM : noteFilesAccessAtom(environmentId),
  );
  const access = AsyncResult.isSuccess(result) ? result.value : null;
  return access ? createNoteFileStore(access) : null;
}
