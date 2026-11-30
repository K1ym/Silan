import { createSilanOperations } from "@t3tools/client-runtime/operations/silan";
import { createSilanDrafts } from "@t3tools/client-runtime/state/silan";
import type { EnvironmentId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentPresentations } from "./presentation";
import { serverEnvironment } from "./server";

export const silan = createSilanOperations(connectionAtomRuntime, {
  configAtom: serverEnvironment.configValueAtom,
  phaseAtom: Atom.family((id: EnvironmentId) =>
    Atom.map(environmentPresentations.presentationAtom(id), (value) => value?.connection.phase),
  ),
});

export const silanDrafts = createSilanDrafts(() =>
  typeof window === "undefined" ? null : window.localStorage,
);
