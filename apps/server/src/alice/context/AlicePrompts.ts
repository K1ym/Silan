// @effect-diagnostics nodeBuiltinImport:off -- load prompt assets once at service startup, including in direct Node entry points.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { ServerConfig } from "../../config.ts";

declare const __ALICE_SYSTEM_PROMPT__: string;
declare const __ALICE_COMPACTION_PROMPT__: string;

const defaults = {
  system:
    typeof __ALICE_SYSTEM_PROMPT__ === "string"
      ? __ALICE_SYSTEM_PROMPT__
      : NodeFS.readFileSync(new URL("../../../prompts/alice/system.md", import.meta.url), "utf8"),
  compaction:
    typeof __ALICE_COMPACTION_PROMPT__ === "string"
      ? __ALICE_COMPACTION_PROMPT__
      : NodeFS.readFileSync(
          new URL("../../../prompts/alice/compaction.md", import.meta.url),
          "utf8",
        ),
};

export function loadAlicePrompts(stateDir?: string) {
  const load = (name: keyof typeof defaults) => {
    let content = defaults[name];
    if (stateDir !== undefined) {
      try {
        content = NodeFS.readFileSync(
          NodePath.join(stateDir, "alice", "prompts", `${name}.md`),
          "utf8",
        );
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
      }
    }
    return { role: "system", content } as const;
  };
  return { system: load("system"), compaction: load("compaction") };
}

export const defaultAlicePrompts = loadAlicePrompts();

export class AlicePrompts extends Context.Service<
  AlicePrompts,
  ReturnType<typeof loadAlicePrompts>
>()("t3/alice/context/AlicePrompts") {}

export const layer = Layer.effect(
  AlicePrompts,
  Effect.gen(function* () {
    const config = Option.getOrUndefined(yield* Effect.serviceOption(ServerConfig));
    return loadAlicePrompts(config?.stateDir);
  }),
);
