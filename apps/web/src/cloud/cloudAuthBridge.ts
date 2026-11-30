import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";

import {
  readHostedPreviewChoice,
  writeHostedPreviewChoice,
} from "../components/cloud/hostedSignInGate.logic";
import { appAtomRegistry } from "../rpc/atomRegistry";

export interface CloudAuthSnapshot {
  readonly loaded: boolean;
  readonly signedIn: boolean;
  readonly openSignIn: (() => void) | null;
}

const DEFAULT_CLOUD_AUTH_SNAPSHOT: CloudAuthSnapshot = {
  loaded: false,
  signedIn: false,
  openSignIn: null,
};

const cloudAuthSnapshotAtom = Atom.make<CloudAuthSnapshot>(DEFAULT_CLOUD_AUTH_SNAPSHOT).pipe(
  Atom.keepAlive,
  Atom.withLabel("cloud-auth-snapshot"),
);

export function setCloudAuthSnapshot(next: CloudAuthSnapshot): void {
  const current = appAtomRegistry.get(cloudAuthSnapshotAtom);
  if (
    current.loaded === next.loaded &&
    current.signedIn === next.signedIn &&
    current.openSignIn === next.openSignIn
  ) {
    return;
  }
  appAtomRegistry.set(cloudAuthSnapshotAtom, next);
}

export function useCloudAuthSnapshot(): CloudAuthSnapshot {
  return useAtomValue(cloudAuthSnapshotAtom);
}

const hostedPreviewDismissedAtom = Atom.make<boolean>(readHostedPreviewChoice()).pipe(
  Atom.keepAlive,
  Atom.withLabel("hosted-preview-dismissed"),
);

export function enterHostedPreview(): void {
  writeHostedPreviewChoice(true);
  appAtomRegistry.set(hostedPreviewDismissedAtom, true);
}

export function exitHostedPreview(): void {
  writeHostedPreviewChoice(false);
  appAtomRegistry.set(hostedPreviewDismissedAtom, false);
}

export function useHostedPreviewDismissed(): boolean {
  return useAtomValue(hostedPreviewDismissedAtom);
}
