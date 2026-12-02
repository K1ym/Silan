import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { defaultSilanPrompts, loadSilanPrompts } from "./SilanPrompts.ts";

it.effect("loads the shipped Markdown and overrides prompts independently", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const state = yield* fs.makeTempDirectoryScoped({ prefix: "silan-prompts-" });
    const prompts = path.join(state, "silan", "prompts");
    yield* fs.makeDirectory(prompts, { recursive: true });
    for (const name of ["system", "compaction", "consolidation"] as const) {
      const file = new URL(`../../../prompts/silan/${name}.md`, import.meta.url);
      assert.equal(
        defaultSilanPrompts[name].content,
        yield* fs.readFileString(yield* path.fromFileUrl(file)),
      );
      assert.deepEqual(loadSilanPrompts(state)[name], defaultSilanPrompts[name]);
    }
    yield* fs.writeFileString(path.join(prompts, "system.md"), "# Local Silan\n");
    assert.deepEqual(loadSilanPrompts(state), {
      system: { role: "system", content: "# Local Silan\n" },
      compaction: defaultSilanPrompts.compaction,
      consolidation: defaultSilanPrompts.consolidation,
    });
    yield* fs.writeFileString(path.join(prompts, "compaction.md"), "Local summary\n");
    assert.deepEqual(loadSilanPrompts(state).compaction, {
      role: "system",
      content: "Local summary\n",
    });
  }).pipe(Effect.provide(NodeServices.layer)),
);
