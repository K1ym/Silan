import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ServerNpmReleaseError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { HttpClient } from "effect/http";
import * as Result from "effect/Result";

import * as ProcessRunner from "../processRunner.ts";
import * as NpmRelease from "./npmRelease.ts";

const makeService = NpmRelease.make().pipe(
  Effect.provideService(ProcessRunner.ProcessRunner, {
    run: () => Effect.die("Silan 1 must not spawn npm for release lookups"),
  }),
  Effect.provideService(
    HttpClient.HttpClient,
    HttpClient.make(() => Effect.die("Silan 1 must not query the public npm registry")),
  ),
  Effect.provide(NodeServices.layer),
);

it.effect.each(["latest", "nightly", "0.1.5", "0.1.5-nightly.20261030.1"])(
  "returns null without spawning npm or querying registry.npmjs.org in Silan 1: %s",
  (spec) =>
    Effect.gen(function* () {
      const service = yield* makeService;
      expect(yield* service.get({ spec })).toBeNull();
    }),
);

it.effect.each(["--registry=https://example.com", "../other", "other-package@latest", "*", ""])(
  "rejects invalid release specs with ServerNpmReleaseError: %s",
  (spec) =>
    Effect.gen(function* () {
      const service = yield* makeService;
      const result = yield* service.get({ spec }).pipe(Effect.result);
      expect(Result.isFailure(result)).toBe(true);
      if (Result.isFailure(result)) {
        expect(result.failure).toBeInstanceOf(ServerNpmReleaseError);
      }
    }),
);
