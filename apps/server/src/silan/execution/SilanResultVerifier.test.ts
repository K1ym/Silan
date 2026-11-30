import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import type { SilanWorkAcceptance } from "@t3tools/contracts/silan/work";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { verifyCriteria } from "./SilanResultVerifier.ts";
import { collectWorkFiles } from "./SilanWorkFiles.ts";

it.effect("checks each machine criterion against recorded files", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped();
    const fixtures = {
      "totals.csv": '\uFEFFcategory,"net,total"\r\n"Books\r\n and music",2\r\n',
      "summary.txt": "The totals cover both groups.",
      "valid.json": '{"total":2}',
      "large.txt": "x".repeat(256 * 1024 + 1),
      "invalid.json": '{"total":}',
      "malformed.csv": 'category,total\n"Books,2',
    };
    for (const [file, value] of Object.entries(fixtures)) {
      yield* fs.writeFileString(path.join(root, file), value);
    }
    const { files } = yield* collectWorkFiles(root);
    const rows = [
      [{ kind: "fileExists", path: "totals.csv" }, { status: "pass" }],
      [
        { kind: "fileExists", path: "large.txt" },
        { status: "fail", reason: "fileTooLarge" },
      ],
      [
        { kind: "fileExists", path: "missing.csv" },
        { status: "fail", reason: "fileNotRecorded" },
      ],
      [
        { kind: "csvColumns", path: "totals.csv", columns: ["net,total"] },
        { status: "pass", evidence: { columns: ["category", "net,total"] } },
      ],
      [
        { kind: "csvColumns", path: "totals.csv", columns: ["gross"] },
        { status: "fail", evidence: { columns: ["category", "net,total"] } },
      ],
      [
        { kind: "csvRowCount", path: "totals.csv", min: 1, max: 1 },
        { status: "pass", evidence: { rowCount: 1 } },
      ],
      [
        { kind: "csvRowCount", path: "totals.csv", min: 2 },
        { status: "fail", evidence: { rowCount: 1 } },
      ],
      [
        { kind: "csvRowCount", path: "totals.csv", max: 0 },
        { status: "fail", evidence: { rowCount: 1 } },
      ],
      [
        { kind: "csvRowCount", path: "malformed.csv", min: 1 },
        { status: "fail", reason: "invalidCsv" },
      ],
      [
        { kind: "textContains", path: "summary.txt", text: "both groups" },
        { status: "pass", evidence: { quote: "both groups" } },
      ],
      [{ kind: "textContains", path: "summary.txt", text: "three groups" }, { status: "fail" }],
      [{ kind: "jsonParses", path: "valid.json" }, { status: "pass" }],
      [
        { kind: "jsonParses", path: "invalid.json" },
        { status: "fail", reason: "invalidJson" },
      ],
    ] as const satisfies ReadonlyArray<
      readonly [NonNullable<SilanWorkAcceptance[number]["check"]>, object]
    >;
    for (const [check, expected] of rows) {
      expect(
        (yield* verifyCriteria(root, files, [{ description: check.kind, check }], []))[0],
      ).toMatchObject(expected);
    }
  }).pipe(Effect.provide(NodeServices.layer)),
);
