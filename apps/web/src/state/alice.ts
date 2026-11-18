import { createAliceOperations } from "@t3tools/client-runtime/operations/alice";
import { createAliceDrafts } from "@t3tools/client-runtime/state/alice";
import type { EnvironmentId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentPresentations } from "./presentation";
import { serverEnvironment } from "./server";

export const alice = createAliceOperations(connectionAtomRuntime, {
  configAtom: serverEnvironment.configValueAtom,
  phaseAtom: Atom.family((id: EnvironmentId) =>
    Atom.map(environmentPresentations.presentationAtom(id), (value) => value?.connection.phase),
  ),
});

export const aliceDrafts = createAliceDrafts(() =>
  typeof window === "undefined" ? null : window.localStorage,
);
