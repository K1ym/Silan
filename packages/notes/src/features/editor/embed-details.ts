import type { Embed } from "../../core/types.ts";

export interface LinkCard {
  title?: string | undefined;
  description?: string | undefined;
  picture?: string | undefined;
  site?: string | undefined;
}

export function readEmbedDetails(_embed: Embed): Promise<Embed | null> {
  return Promise.resolve(null);
}

export function readLinkCard(_url: string): Promise<LinkCard | null> {
  return Promise.resolve(null);
}

export function publicPicture(_url: string): Promise<string | null> {
  return Promise.resolve(null);
}
