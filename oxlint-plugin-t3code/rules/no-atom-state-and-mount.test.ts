import { assert, describe } from "@effect/vitest";

import { createOxlintRuleHarness } from "../test/utils.ts";

const rule = createOxlintRuleHarness("t3code/no-atom-state-and-mount");
const reports = (output: string) => output.match(/t3code\(no-atom-state-and-mount\)/g)?.length ?? 0;

describe("t3code/no-atom-state-and-mount", () => {
  rule.invalid(
    "reports the credentialRequestsAtom re-entrancy bug pattern",
    `
      const pendingCredentialRequestsAtom = Atom.family((id: string) =>
        Atom.make((get) => {
          if (get(accessAtom(id)) !== "ready") return [];
          get.mount(streamAtom(id));
          get.mount(credentialRequestsAtom(id));
          return selectPending(get(stateAtom(id)));
        }),
      );
    `,
    (output) => {
      assert.strictEqual(reports(output), 1);
      assert.match(output, /re-entrancy loop/i);
      assert.match(output, /keeper\/sync atom/i);
    },
  );

  rule.invalid(
    "reports the environmentWorksAtom re-entrancy bug pattern",
    `
      const environmentWorksAtom = Atom.family((id: string) =>
        Atom.make((get) => {
          if (!get(workCapability(id)) || get(accessAtom(id)) !== "ready") return [];
          get.mount(streamAtom(id));
          get.mount(listAtom(id));
          const conversations = get(stateAtom(id)).conversations;
          return conversations;
        }),
      );
    `,
    (output) => assert.strictEqual(reports(output), 1),
  );

  rule.invalid(
    "reports runtime.atom, equivalent *StateAtom readers, and local aliases",
    `
      const badRuntimeAtom = runtime.atom((ctx) => {
        ctx.mount(streamAtom(id));
        const shell = ctx(shellStateAtom(id));
        return shell;
      });
      const badAliasAtom = Atom.make((get) => {
        const currentState = input.stateAtom(id);
        get.mount(listAtom(id));
        return get(currentState);
      });
    `,
    (output) => assert.strictEqual(reports(output), 2),
  );

  rule.valid(
    "allows the fixed credentialRequestsSyncAtom keeper + reader split",
    `
      const credentialRequestsSyncAtom = Atom.family((id: string) =>
        Atom.make((get): boolean => {
          if (get(accessAtom(id)) !== "ready") return false;
          get.mount(streamAtom(id));
          get.mount(credentialRequestsAtom(id));
          return true;
        }),
      );

      const pendingCredentialRequestsAtom = Atom.family((id: string) =>
        Atom.make((get) => {
          if (!get(credentialRequestsSyncAtom(id))) return [];
          return selectPending(get(stateAtom(id)));
        }),
      );
    `,
  );

  rule.valid(
    "allows the fixed environmentWorksSyncAtom keeper + reader split",
    `
      const environmentWorksSyncAtom = Atom.family((id: string) =>
        Atom.make((get): boolean => {
          if (!get(workCapability(id)) || get(accessAtom(id)) !== "ready") return false;
          get.mount(streamAtom(id));
          get.mount(listAtom(id));
          return true;
        }),
      );

      const environmentWorksAtom = Atom.family((id: string) =>
        Atom.make((get) => {
          if (!get(environmentWorksSyncAtom(id))) return [];
          return get(stateAtom(id)).conversations;
        }),
      );
    `,
  );

  rule.valid(
    "allows non-reactive get.once / get.registry.get reads alongside get.mount",
    `
      const keepAliveAtom = Atom.make((get) => {
        const stateAtom = input.stateAtom(envId, threadId);
        if (isDone(get.once(stateAtom))) return;
        get.mount(input.stateAtom(envId, threadId));
      });

      const queryAtom = runtime.atom((get) => {
        get.mount(resumeAtom);
        return Effect.sync(() => get.registry.get(stateAtom(id)));
      });
    `,
  );

  rule.valid(
    "isolates nested atom getters so reads in one do not combine with mounts in another",
    `
      const outer = Atom.make((get) => {
        get.mount(streamAtom(id));
        return Atom.make((innerGet) => innerGet(stateAtom(id)));
      });
    `,
  );
});
