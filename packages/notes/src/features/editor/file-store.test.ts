import { describe, expect, it, vi } from "vite-plus/test";

import type { StoredFile } from "../../core/types.ts";
import type { NoteFileStore } from "../../platform/client.ts";
import {
  MAX_FILE_BYTES,
  notShown,
  peekFileUrl,
  refuseFiles,
  showFile,
  stageFile,
} from "./file-store.ts";

const stored = (path: string, extra: Partial<StoredFile> = {}): StoredFile => ({
  path,
  owner: "member",
  name: "note.txt",
  size: 4,
  type: "text/plain",
  ...extra,
});

const FILE_ID = /^files\/([A-Za-z0-9_-]{8,128})$/;

const fakeStore = (overrides: Partial<NoteFileStore> = {}): NoteFileStore => ({
  upload: () => Promise.reject(new Error("unused")),
  resolveUrl: (path) => {
    const match = FILE_ID.exec(path);
    return match ? `/api/silan/notes/files/${match[1]}` : null;
  },
  downloadUrl: (path) => {
    const match = FILE_ID.exec(path);
    return match ? `/api/silan/notes/files/${match[1]}?download=1` : null;
  },
  ...overrides,
});

const textFile = (bytes: number) =>
  new File([new Uint8Array(bytes)], "note.txt", { type: "text/plain" });

describe("refuseFiles", () => {
  it("refuses only when there is no store or a file is over the limit", () => {
    expect(refuseFiles(null, [textFile(1)])).toBe("File uploads are unavailable in Notes.");
    expect(refuseFiles(fakeStore(), [textFile(MAX_FILE_BYTES + 1)])).toBe(
      "Each file can be at most 7.5 MB.",
    );
    expect(refuseFiles(fakeStore(), [textFile(1)])).toBeNull();
    expect(refuseFiles(null, [])).toBeNull();
  });
});

describe("showFile", () => {
  it("reads a stored file through the store's resolver", async () => {
    const shown = showFile(fakeStore(), stored("files/abc12345"));
    expect(shown.url).toBe("/api/silan/notes/files/abc12345");
    await expect(shown.ready).resolves.toBe("/api/silan/notes/files/abc12345");
  });

  it("shows nothing for a path the store cannot resolve", async () => {
    const stagedPath = showFile(fakeStore(), stored("files/staged/gone"));
    expect(stagedPath.url).toBeNull();
    await expect(stagedPath.ready).rejects.toThrow();
    const unresolved = showFile(fakeStore({ resolveUrl: () => null }), stored("files/abc12345"));
    expect(unresolved.url).toBeNull();
    await expect(unresolved.ready).rejects.toThrow();
  });

  it("does not peek a URL for a foreign file before the store answers", () => {
    expect(peekFileUrl(stored("files/abc12345"))).toBeNull();
    expect(notShown().url).toBeNull();
  });
});

describe("stageFile", () => {
  it("stages local bytes, then settles the block reference on the committed path", async () => {
    vi.stubGlobal("URL", {
      ...URL,
      createObjectURL: () => "blob:staged",
      revokeObjectURL: () => undefined,
    });
    const uploads: string[] = [];
    const store = fakeStore({
      upload: (input) => {
        uploads.push(input.pageId);
        return Promise.resolve(stored("files/server123", { name: input.file.name }));
      },
    });
    const staged = await stageFile(store, textFile(4), { pageId: "page1", owner: "member" });
    expect(staged.file.path).toMatch(/^files\/staged\//);
    // Staged bytes paint from the local object URL, never a guessed remote one.
    expect(peekFileUrl(staged.file)).toBe("blob:staged");
    const settled = await staged.transfer();
    expect(uploads).toEqual(["page1"]);
    expect(settled.path).toBe("files/server123");
    // A committed file still paints from local bytes while the reference settles.
    expect(peekFileUrl(settled)).toBe("blob:staged");
    // The settle contract: a truthy preview on the committed path.
    expect(settled.preview).toBe("files/server123");
    vi.unstubAllGlobals();
  });
});
