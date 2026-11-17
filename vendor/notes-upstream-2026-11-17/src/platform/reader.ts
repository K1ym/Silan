import { ready, type OpenPublication } from "@terminus-ai/sdk";
import { SHARED_FILES_BUCKET, type PlatformClient } from "./client";

/** What a published page's editor asks of the platform (spec/notes-publish):
 *  its pictures, each read through the publication — a shared page's from
 *  its space's bucket — and its visitor, by name where they are signed in.
 *  Nothing of a workspace: no spaces, no presence, no files written (a
 *  visitor adds none), nothing kept. */
export async function readerPlatform(open: OpenPublication): Promise<PlatformClient> {
  const info = await ready().catch(() => null);
  const user = info && !info.guest && info.user ? info.user : { id: "", handle: "", displayName: "Guest", avatarUrl: null };
  const urlOf = (path: string, space?: string) => open.fileUrl(path, space ? SHARED_FILES_BUCKET : undefined);
  const none = () => Promise.reject(new Error("A published page keeps nothing of a workspace"));
  return {
    bootstrap: { appId: info?.appId ?? "", installationId: null, appName: "Notes", user },
    presence: {
      set: () => Promise.resolve(),
      watch: () => Promise.resolve(() => undefined),
      release: () => Promise.resolve(),
    },
    users: { search: () => Promise.resolve([]) },
    files: {
      url: (path: string, { space }: { space?: string }) => {
        const url = urlOf(path, space);
        return { url, ready: Promise.resolve(url), release() {} };
      },
      read: async (path: string, { space }: { space?: string }) => (await fetch(urlOf(path, space))).blob(),
      write: () => Promise.reject(new Error("A visitor adds no pictures or files to a published page")),
    },
    usage: none,
    exportData: none,
    close: () => Promise.resolve(),
  } as unknown as PlatformClient;
}
