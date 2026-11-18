import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { defaultAlicePrompts, loadAlicePrompts } from "./AlicePrompts.ts";

it.effect("loads the shipped Markdown and overrides prompts independently", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const state = yield* fs.makeTempDirectoryScoped({ prefix: "alice-prompts-" });
    const prompts = path.join(state, "alice", "prompts");
    yield* fs.makeDirectory(prompts, { recursive: true });
    for (const name of ["system", "compaction"] as const) {
      const file = new URL(`../../../prompts/alice/${name}.md`, import.meta.url);
      assert.equal(
        defaultAlicePrompts[name].content,
        yield* fs.readFileString(yield* path.fromFileUrl(file)),
      );
      assert.deepEqual(loadAlicePrompts(state)[name], defaultAlicePrompts[name]);
    }
    yield* fs.writeFileString(path.join(prompts, "system.md"), "# Local Alice\n");
    assert.deepEqual(loadAlicePrompts(state), {
      system: { role: "system", content: "# Local Alice\n" },
      compaction: defaultAlicePrompts.compaction,
    });
    yield* fs.writeFileString(path.join(prompts, "compaction.md"), "Local summary\n");
    assert.deepEqual(loadAlicePrompts(state).compaction, {
      role: "system",
      content: "Local summary\n",
    });
  }).pipe(Effect.provide(NodeServices.layer)),
);
