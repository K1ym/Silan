import type { WorkspaceState } from "../core/types.ts";

export interface Reading {
  readonly ready: Promise<void>;
  release(): void;
}

const available: Reading = { ready: Promise.resolve(), release() {} };

export interface LocalPlane {
  readonly getState: () => WorkspaceState;
  readonly subscribe: (listener: () => void) => () => void;
  readonly blockStamp: (pageId: string, blockId: string) => { at: string; by: string } | null;
  readonly readPage: (pageId: string) => Promise<void>;
}

export function readPage(plane: LocalPlane, id: string): Reading {
  if (plane.getState().pages[id] && !plane.getState().pages[id]?.body_unread) return available;
  const ready = plane.readPage(id);
  void ready.catch(() => undefined);
  return { ready, release() {} };
}

export function readProjected(): Reading {
  return available;
}
