import {
  SILAN_WORK_FILE_PREVIEW_BYTES,
  SILAN_WORK_MAX_COLUMNS,
  SILAN_WORK_MAX_COLUMN_LENGTH,
  SilanWorkError,
  type SilanRecordWorkJudgement,
  type SilanWorkAcceptance,
  type SilanWorkCriterionOutcome,
  type SilanWorkEvidence,
  type SilanWorkResult,
} from "@t3tools/contracts/silan/work";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";

import { readRecordedWorkFile } from "./SilanWorkFiles.ts";

type Criterion = SilanWorkAcceptance[number];
type FailureReason = Extract<SilanWorkCriterionOutcome, { status: "fail" }>["reason"];

function inspectCsv(text: string) {
  if (!text) return;
  const field = /(?:"((?:[^"]|"")*)"|([^",\r\n]*))(?=,|\r\n|\r|\n|$)/uy;
  const header: string[] = [];
  let offset = 0;
  let width = 0;
  let rows = 0;
  do {
    field.lastIndex = offset;
    const match = field.exec(text);
    if (!match) return;
    offset = field.lastIndex;
    width++;
    if (rows === 0) header.push(match[1]?.replaceAll('""', '"') ?? match[2] ?? "");
    if (text[offset] === ",") {
      offset++;
      continue;
    }
    if (width !== header.length) return;
    rows++;
    width = 0;
    if (text[offset] === "\r" && text[offset + 1] === "\n") offset++;
    offset++;
  } while (offset <= text.length && (offset < text.length || text[offset - 1] === ","));
  return { header, rowCount: rows - 1 };
}

function decodeText(bytes: Uint8Array) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

function previewText(bytes: Uint8Array) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  try {
    return decoder.decode(bytes.subarray(0, SILAN_WORK_FILE_PREVIEW_BYTES), {
      stream: bytes.length > SILAN_WORK_FILE_PREVIEW_BYTES,
    });
  } catch {
    return undefined;
  }
}

export const readWorkFile = Effect.fn("SilanResultVerifier.readWorkFile")(function* (
  directory: string,
  files: SilanWorkResult["files"],
  path: string,
) {
  const { recorded, bytes } = yield* readRecordedWorkFile(directory, files, path);
  const text = previewText(bytes);
  if (text === undefined) return yield* new SilanWorkError({ reason: "invalidText" });
  return {
    path: recorded.path,
    sha256: recorded.sha256,
    text,
    truncated: bytes.length > SILAN_WORK_FILE_PREVIEW_BYTES,
  };
});

function machineOutcome(check: NonNullable<Criterion["check"]>, bytes: Uint8Array) {
  if (check.kind === "fileExists") return { pass: true };
  const text = decodeText(bytes);
  if (text === undefined) return { pass: false, reason: "invalidText" } as const;
  switch (check.kind) {
    case "textContains":
      return text.includes(check.text) ? { pass: true, quote: check.text } : { pass: false };
    case "jsonParses":
      try {
        JSON.parse(text);
        return { pass: true };
      } catch {
        return { pass: false, reason: "invalidJson" } as const;
      }
    case "csvColumns":
    case "csvRowCount": {
      const csv = inspectCsv(text);
      if (!csv) return { pass: false, reason: "invalidCsv" } as const;
      return check.kind === "csvColumns"
        ? {
            pass: check.columns.every((column) => csv.header.includes(column)),
            columns: csv.header
              .slice(0, SILAN_WORK_MAX_COLUMNS)
              .map((column) => Array.from(column).slice(0, SILAN_WORK_MAX_COLUMN_LENGTH).join("")),
          }
        : {
            pass: csv.rowCount >= (check.min ?? 0) && csv.rowCount <= (check.max ?? Infinity),
            rowCount: csv.rowCount,
          };
    }
  }
}

export const verifyCriteria = Effect.fn("SilanResultVerifier.verifyCriteria")(function* (
  directory: string,
  files: SilanWorkResult["files"],
  acceptance: SilanWorkAcceptance,
  previous: ReadonlyArray<SilanWorkCriterionOutcome>,
  judgement?: SilanRecordWorkJudgement,
) {
  const reads = new Map<
    string,
    Result.Result<Effect.Success<ReturnType<typeof readRecordedWorkFile>>, SilanWorkError>
  >();
  return yield* Effect.forEach(acceptance, ({ description, check }, criterion) =>
    Effect.gen(function* () {
      const identity = { criterion, description };
      const prior = previous[criterion];
      const cited = judgement?.criterion === criterion && !check ? judgement : undefined;
      const saved =
        !check && prior?.status !== "needsJudgement" && prior?.evidence?.quote ? prior : undefined;
      const path = check?.path ?? cited?.path ?? saved?.evidence?.path;
      if (!path)
        return { ...identity, status: "needsJudgement" } satisfies SilanWorkCriterionOutcome;
      const failed = (reason: FailureReason, evidence?: SilanWorkEvidence) => ({
        ...identity,
        status: "fail" as const,
        path,
        ...(reason ? { reason } : {}),
        ...(evidence ? { evidence } : {}),
      });
      let read = reads.get(path);
      if (!read) {
        read = yield* Effect.result(readRecordedWorkFile(directory, files, path));
        reads.set(path, read);
      }
      if (Result.isFailure(read)) {
        const { reason } = read.failure;
        if (cited || reason === "invalidScope") return yield* read.failure;
        if (reason === "fileNotRecorded" || reason === "resultChanged" || reason === "fileTooLarge")
          return failed(
            reason,
            files.find((file) => file.path === path),
          );
        return yield* read.failure;
      }
      const { bytes, recorded } = read.success;
      if (check) {
        const { pass, reason, ...observed } = machineOutcome(check, bytes);
        const evidence = { ...recorded, ...observed };
        return pass
          ? ({ ...identity, status: "pass", evidence } satisfies SilanWorkCriterionOutcome)
          : failed(reason ?? "checkMismatch", evidence);
      }
      const quote = cited?.quote ?? saved?.evidence?.quote;
      const sha = cited?.sha256 ?? saved?.evidence?.sha256;
      if (!quote?.trim() || sha !== recorded.sha256 || !previewText(bytes)?.includes(quote))
        return yield* new SilanWorkError({ reason: "invalidEvidence" });
      const evidence = { ...recorded, quote };
      return (cited?.outcome ?? saved?.status) === "pass"
        ? ({ ...identity, status: "pass", evidence } satisfies SilanWorkCriterionOutcome)
        : failed(undefined, evidence);
    }),
  );
});
