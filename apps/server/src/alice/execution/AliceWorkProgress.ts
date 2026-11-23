import type * as Path from "effect/Path";
import type {
  AliceWorkProgress,
  AliceWorkProgressStep,
  AliceWorkTestCount,
} from "@t3tools/contracts/alice/work";
import {
  ALICE_WORK_PROGRESS_MAX_FILES,
  ALICE_WORK_PROGRESS_MAX_STEP_LENGTH,
  ALICE_WORK_PROGRESS_MAX_STEPS,
} from "@t3tools/contracts/alice/work";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts";

/** The fields of the `workProgress` run event that change for one turn item. */
export interface AliceWorkProgressDelta {
  readonly revision: number;
  readonly steps?: ReadonlyArray<AliceWorkProgressStep>;
  readonly stepsBefore?: number;
  readonly stepsAfter?: number;
  readonly tests?: AliceWorkTestCount;
  readonly filesAdded?: { readonly from: number; readonly paths: ReadonlyArray<string> };
  readonly filesTruncated?: true;
  readonly filesOutside?: number;
}

/**
 * The item kinds that can change client-visible progress. Cheap gate for
 * `observe` so streaming assistant/output updates never reach the claim.
 */
export const isWorkProgressItem = (item: OrchestrationV2TurnItem): boolean =>
  item.type === "todo_list" ||
  (item.type === "file_change" && item.status === "completed") ||
  (item.type === "command_execution" && TERMINAL.has(item.status) && item.output !== undefined);

const ANSI_ESCAPE = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

// The schema bounds step text in UTF-16 units; cutting there must not leave a
// lone high surrogate at the end.
const truncate = (text: string, max: number) => {
  const trimmed = text.trim();
  if (trimmed.length <= max) return trimmed;
  const cut = trimmed.slice(0, max);
  const tail = cut.charCodeAt(cut.length - 1);
  return tail >= 0xd800 && tail <= 0xdbff ? cut.slice(0, -1) : cut;
};

const sameSteps = (
  a: ReadonlyArray<AliceWorkProgressStep> | undefined,
  b: ReadonlyArray<AliceWorkProgressStep>,
) =>
  a !== undefined &&
  a.length === b.length &&
  a.every((step, index) => step.text === b[index]!.text && step.status === b[index]!.status);

const windowSteps = (item: Extract<OrchestrationV2TurnItem, { type: "todo_list" }>) => {
  const steps = item.steps.map((step) => ({
    text: truncate(step.text, ALICE_WORK_PROGRESS_MAX_STEP_LENGTH) || "…",
    status: step.status,
  }));
  const total = steps.length;
  if (total <= ALICE_WORK_PROGRESS_MAX_STEPS) {
    return { steps, stepsBefore: 0, stepsAfter: 0 };
  }
  // Keep the active step inside the window with a few finished ones above it.
  const running = steps.findIndex(({ status }) => status === "running");
  const pending = running === -1 ? steps.findIndex(({ status }) => status === "pending") : -1;
  const anchor = running !== -1 ? running : pending !== -1 ? pending : total - 1;
  const start = Math.min(Math.max(anchor - 5, 0), total - ALICE_WORK_PROGRESS_MAX_STEPS);
  return {
    steps: steps.slice(start, start + ALICE_WORK_PROGRESS_MAX_STEPS),
    stepsBefore: start,
    stepsAfter: total - start - ALICE_WORK_PROGRESS_MAX_STEPS,
  };
};

const COMMAND_OUTPUT_TAIL = 4096;

const numberIn = (text: string, pattern: RegExp) => {
  const match = text.match(pattern);
  return match ? Number(match[1]) : 0;
};

const vitestCount = (output: string): AliceWorkTestCount | undefined => {
  let count: AliceWorkTestCount | undefined;
  for (const match of output.matchAll(/^\s*Tests\s{2,}(.*?)\((\d+)\)\s*$/gm)) {
    const parts = match[1]!;
    count = {
      passed: numberIn(parts, /(\d+) passed\b/),
      failed: numberIn(parts, /(\d+) failed\b/),
      total: Number(match[2]),
    };
  }
  return count;
};

const jestCount = (output: string): AliceWorkTestCount | undefined => {
  let count: AliceWorkTestCount | undefined;
  for (const match of output.matchAll(/^Tests:\s+(.*?)(\d+) total\s*$/gm)) {
    const parts = match[1]!;
    count = {
      passed: numberIn(parts, /(\d+) passed\b/),
      failed: numberIn(parts, /(\d+) failed\b/),
      total: Number(match[2]),
    };
  }
  return count;
};

const pytestCount = (output: string): AliceWorkTestCount | undefined => {
  let count: AliceWorkTestCount | undefined;
  for (const match of output.matchAll(/^=+ (.*) in [\d.]+s(?: \([^)]*\))? =+\s*$/gm)) {
    const parts = match[1]!;
    const passed = numberIn(parts, /(\d+) passed\b/);
    const failed = numberIn(parts, /(\d+) failed\b/) + numberIn(parts, /(\d+) errors?\b/);
    const total =
      passed +
      failed +
      numberIn(parts, /(\d+) skipped\b/) +
      numberIn(parts, /(\d+) xfailed\b/) +
      numberIn(parts, /(\d+) xpassed\b/);
    count = { passed, failed, total };
  }
  return count;
};

const cargoCount = (output: string): AliceWorkTestCount | undefined => {
  let count: AliceWorkTestCount | undefined;
  for (const match of output.matchAll(
    /^test result: (?:ok|FAILED)\. (\d+) passed; (\d+) failed; (\d+) ignored;/gm,
  )) {
    const passed = Number(match[1]);
    const failed = Number(match[2]);
    const ignored = Number(match[3]);
    count =
      count === undefined
        ? { passed, failed, total: passed + failed + ignored }
        : {
            passed: count.passed + passed,
            failed: count.failed + failed,
            total: count.total + passed + failed + ignored,
          };
  }
  return count;
};

const mochaCount = (output: string): AliceWorkTestCount | undefined => {
  const lines = output.split("\n");
  let count: AliceWorkTestCount | undefined;
  for (let index = 0; index < lines.length; index++) {
    const passing = lines[index]!.match(/^\s*(\d+) passing \(/);
    if (!passing) continue;
    let failing = 0;
    let pending = 0;
    for (let rest = index + 1; rest < lines.length; rest++) {
      const line = lines[rest]!;
      const failed = line.match(/^\s*(\d+) failing\s*$/);
      if (failed) {
        failing = Number(failed[1]);
        continue;
      }
      const skipped = line.match(/^\s*(\d+) pending\s*$/);
      if (skipped) {
        pending = Number(skipped[1]);
        continue;
      }
      if (line.match(/^\s*\d+ passing \(/)) break;
    }
    count = {
      passed: Number(passing[1]),
      failed: failing,
      total: Number(passing[1]) + failing + pending,
    };
  }
  return count;
};

const testCounts = [vitestCount, jestCount, pytestCount, cargoCount, mochaCount] as const;

const testsFromOutput = (output: string): AliceWorkTestCount | undefined => {
  const tail = output.slice(-COMMAND_OUTPUT_TAIL).replace(ANSI_ESCAPE, "");
  let count: AliceWorkTestCount | undefined;
  let matched = 0;
  for (const parse of testCounts) {
    const next = parse(tail);
    if (next === undefined) continue;
    matched += 1;
    count = next;
  }
  // Lines from two different frameworks make the summary ambiguous.
  return matched === 1 ? count : undefined;
};

const sameTests = (a: AliceWorkTestCount | undefined, b: AliceWorkTestCount) =>
  a !== undefined && a.passed === b.passed && a.failed === b.failed && a.total === b.total;

const TERMINAL = new Set(["completed", "failed"]);

/**
 * Fold one stored `turn-item.updated` into the attempt's client-visible
 * progress. Returns undefined when nothing visible changed, so callers skip
 * the write and the push entirely.
 */
export const nextWorkProgress = (
  previous: AliceWorkProgress | undefined,
  item: OrchestrationV2TurnItem,
  directory: string,
  path: Path.Path,
): { readonly progress: AliceWorkProgress; readonly delta: AliceWorkProgressDelta } | undefined => {
  const files = [...(previous?.files ?? [])];
  let steps = previous?.steps;
  let stepsBefore = previous?.stepsBefore ?? 0;
  let stepsAfter = previous?.stepsAfter ?? 0;
  let tests = previous?.tests;
  let filesTruncated = previous?.filesTruncated === true;
  let filesOutside = previous?.filesOutside ?? 0;
  if (!isWorkProgressItem(item)) return undefined;
  const delta: {
    -readonly [K in keyof AliceWorkProgressDelta]: AliceWorkProgressDelta[K];
  } = { revision: (previous?.revision ?? 0) + 1 };

  if (item.type === "todo_list") {
    const next = windowSteps(item);
    const countersChanged = next.stepsBefore !== stepsBefore || next.stepsAfter !== stepsAfter;
    if (sameSteps(steps, next.steps) && !countersChanged) return undefined;
    steps = next.steps;
    stepsBefore = next.stepsBefore;
    stepsAfter = next.stepsAfter;
    delta.steps = steps;
    if (stepsBefore > 0) delta.stepsBefore = stepsBefore;
    if (stepsAfter > 0) delta.stepsAfter = stepsAfter;
  } else if (item.type === "file_change") {
    const resolved = path.resolve(directory, item.fileName);
    const relative = path.relative(directory, resolved);
    if (
      relative === "" ||
      relative === ".." ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    ) {
      filesOutside += 1;
      delta.filesOutside = filesOutside;
    } else {
      const name = relative.split(path.sep).join("/");
      if (files.includes(name)) return undefined;
      if (files.length >= ALICE_WORK_PROGRESS_MAX_FILES) {
        if (filesTruncated) return undefined;
        filesTruncated = true;
        delta.filesTruncated = true;
      } else {
        delta.filesAdded = { from: files.length, paths: [name] };
        files.push(name);
      }
    }
  } else if (item.type === "command_execution") {
    const count = testsFromOutput(item.output!);
    if (count === undefined || sameTests(tests, count)) return undefined;
    tests = count;
    delta.tests = tests;
  } else {
    return undefined;
  }

  return {
    progress: {
      revision: delta.revision,
      ...(steps === undefined ? {} : { steps }),
      ...(stepsBefore > 0 ? { stepsBefore } : {}),
      ...(stepsAfter > 0 ? { stepsAfter } : {}),
      ...(tests === undefined ? {} : { tests }),
      files,
      ...(filesTruncated ? { filesTruncated: true as const } : {}),
      ...(filesOutside > 0 ? { filesOutside } : {}),
    },
    delta,
  };
};
