// @effect-diagnostics-next-line nodeBuiltinImport:off -- Host gate spawns user-approved scripts directly with bounded streaming capture.
import * as NodeChildProcess from "node:child_process";
import * as NodeOS from "node:os";

import type { ThreadId } from "@t3tools/contracts";
import type { SilanCredentialId } from "@t3tools/contracts/silan/credentials";
import type { SilanAccessDeniedError } from "@t3tools/contracts/silan/protocol";
import {
  SilanRunWorkGateInput,
  SilanWork,
  SilanWorkError,
  type SilanRecordWorkGateReceiptInput,
  type SilanRunWorkGateResult,
  type SilanWorkDelegation,
  type SilanWorkGateReceipt,
  type SilanWorkId,
} from "@t3tools/contracts/silan/work";
import type * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import type * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import {
  redactCredentialValues,
  type RedactableSecret,
  type SilanCredentials,
} from "../foundation/SilanCredentials.ts";
import type { SilanOwner } from "../foundation/SilanStore.ts";
import type * as SilanExecutionPort from "./port/SilanExecutionPort.ts";
import { canonicalWorkPath } from "./SilanWorkFiles.ts";

const DEFAULT_GATE_TIMEOUT_MS = 600_000;
const MAX_CAPTURE_CHARS = 65_536;
const MAX_SUMMARY_CHARS = 2_000;
const GATE_ALL_PASSED_MARKER = "[gate] ALL PASSED";

const decodeWork = Schema.decodeSync(Schema.fromJsonString(SilanWork));
const decodeRunGateInput = Schema.decodeEffect(SilanRunWorkGateInput, {
  onExcessProperty: "error",
});

type Authorize = Effect.Effect<SilanOwner, SilanAccessDeniedError>;
type WorkOwnerOrAuthorize = SilanOwner | Authorize;

const resolveOwner = (
  ownerOrAuthorize: WorkOwnerOrAuthorize,
): Effect.Effect<SilanOwner, SilanAccessDeniedError> =>
  Effect.isEffect(ownerOrAuthorize) ? ownerOrAuthorize : Effect.succeed(ownerOrAuthorize);

const fail = (reason: SilanWorkError["reason"], detail?: string) =>
  new SilanWorkError(detail === undefined ? { reason } : { reason, detail });

const failed = () => Effect.fail(fail("failed"));

function isStrictSubpath(path: Path.Path, root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function appendTail(current: string, chunk: string, maxChars: number): string {
  const combined = current + chunk;
  return combined.length <= maxChars ? combined : combined.slice(-maxChars);
}

function formatGateSummary(
  redactedTail: string,
  exitCode: number,
  durationMs: number,
  timedOut: boolean,
): string {
  const header = timedOut
    ? `exit=${exitCode} timedOut=true durationMs=${durationMs}`
    : `exit=${exitCode} durationMs=${durationMs}`;
  const trimmed = redactedTail.trim();
  if (trimmed.length === 0) return header.slice(0, MAX_SUMMARY_CHARS);
  const full = `${header}\n${trimmed}`;
  if (full.length <= MAX_SUMMARY_CHARS) return full;
  const available = MAX_SUMMARY_CHARS - header.length - 5;
  if (available <= 0) return header.slice(0, MAX_SUMMARY_CHARS);
  return `${header}\n...\n${trimmed.slice(-available)}`;
}

export interface HostGateProcessRequest {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly timeoutMs: number;
}

export interface HostGateProcessOutcome {
  readonly exitCode: number;
  readonly outputTail: string;
  readonly sawAllPassedMarker: boolean;
  readonly timedOut: boolean;
}

const spawnHostGateProcess = (
  request: HostGateProcessRequest,
): Effect.Effect<HostGateProcessOutcome, SilanWorkError> => {
  let outputTail = "";
  let sawAllPassedMarker = false;
  let markerWindow = "";

  const runChild = Effect.callback<HostGateProcessOutcome, SilanWorkError>((resume) => {
    const child = NodeChildProcess.spawn(request.command, [...request.args], {
      cwd: request.cwd,
      env: request.env,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let settled = false;

    const observeChunk = (buf: Buffer | string) => {
      const text = typeof buf === "string" ? buf : buf.toString("utf8");
      outputTail = appendTail(outputTail, text, MAX_CAPTURE_CHARS);
      markerWindow = appendTail(markerWindow, text, 512);
      if (!sawAllPassedMarker && markerWindow.includes(GATE_ALL_PASSED_MARKER)) {
        sawAllPassedMarker = true;
      }
    };

    child.stdout?.on("data", observeChunk);
    child.stderr?.on("data", observeChunk);

    child.once("error", (err) => {
      if (settled) return;
      settled = true;
      resume(Effect.fail(fail("failed", err.message)));
    });

    child.once("close", (code, signal) => {
      if (settled) return;
      settled = true;
      const exitCode = code ?? (signal ? 128 : 1);
      resume(
        Effect.succeed({
          exitCode,
          outputTail,
          sawAllPassedMarker,
          timedOut: false,
        }),
      );
    });

    return Effect.sync(() => {
      if (!settled) {
        settled = true;
        child.kill("SIGKILL");
      }
    });
  });

  return runChild.pipe(
    Effect.timeoutOption(Duration.millis(request.timeoutMs)),
    Effect.map((maybeOutcome) =>
      Option.getOrElse(maybeOutcome, () => ({
        exitCode: 124,
        outputTail,
        sawAllPassedMarker,
        timedOut: true,
      })),
    ),
  );
};

export interface WorkHostGateRunnerDeps {
  readonly sql: SqlClient.SqlClient;
  readonly fs: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly random: SecureRandom.SecureRandom["Service"];
  readonly execution: SilanExecutionPort.SilanExecutionPort["Service"];
  readonly credentials: SilanCredentials["Service"] | undefined;
  readonly lock: KeyedLock.KeyedLock<SilanWorkId>;
  readonly latest: (workId: SilanWorkId) => Effect.Effect<
    | {
        readonly directory: string;
        readonly providerSequence: number;
        readonly delegation: SilanWorkDelegation;
      }
    | undefined,
    SqlError
  >;
  readonly loadRedactionSecrets: (
    owner: SilanOwner,
    work: SilanWork,
    threadId: ThreadId,
  ) => Effect.Effect<ReadonlyArray<RedactableSecret>>;
  readonly recordWorkGateReceipt: (
    ownerOrAuthorize: WorkOwnerOrAuthorize,
    input: SilanRecordWorkGateReceiptInput,
  ) => Effect.Effect<
    { readonly work: SilanWork; readonly receipt: SilanWorkGateReceipt },
    SilanAccessDeniedError | SilanWorkError
  >;
  readonly runProcess?: (
    request: HostGateProcessRequest,
  ) => Effect.Effect<HostGateProcessOutcome, SilanWorkError>;
}

export function makeWorkHostGateRunner(deps: WorkHostGateRunnerDeps) {
  const runProcess = deps.runProcess ?? spawnHostGateProcess;

  const readOwnedWork = Effect.fn("SilanWorkHostGateRunner.readOwnedWork")(function* (
    owner: SilanOwner,
    workId: SilanWorkId,
  ) {
    const [row] = yield* deps.sql<{ readonly json: string }>`
      SELECT work_json AS json FROM silan_work
      WHERE id = ${workId} AND environment_id = ${owner.environmentId}
        AND owner_scope = ${owner.ownerScope} AND principal_id = ${owner.principalId}
    `;
    if (!row) return yield* fail("notFound");
    return decodeWork(row.json);
  });

  const resolveAllowedScriptPath = Effect.fn("SilanWorkHostGateRunner.resolveAllowedScriptPath")(
    function* (owner: SilanOwner, workDir: string, rawScriptPath: string) {
      const candidate = deps.path.isAbsolute(rawScriptPath)
        ? deps.path.resolve(rawScriptPath)
        : deps.path.resolve(workDir, rawScriptPath);

      const stat = yield* deps.fs
        .stat(candidate)
        .pipe(Effect.mapError(() => fail("invalidScope", "Gate script path does not exist.")));
      if (stat.type !== "File") {
        return yield* fail("invalidScope", "Gate script path must be a regular file.");
      }
      const realScriptPath = yield* deps.fs
        .realPath(candidate)
        .pipe(Effect.mapError(() => fail("invalidScope", "Could not resolve gate script path.")));

      const mountRows = yield* deps.sql<{ readonly workspaceRoot: string }>`
        SELECT DISTINCT workspace_root AS workspaceRoot
        FROM silan_space_mounts
        WHERE environment_id = ${owner.environmentId}
          AND owner_scope = ${owner.ownerScope}
          AND needs_relink = 0
          AND workspace_root IS NOT NULL
      `;

      let allowed = false;
      for (const mountRow of mountRows) {
        const realRoot = yield* deps.fs
          .realPath(mountRow.workspaceRoot)
          .pipe(Effect.orElseSucceed(() => null));
        if (realRoot !== null && isStrictSubpath(deps.path, realRoot, realScriptPath)) {
          allowed = true;
          break;
        }
      }
      if (!allowed) {
        return yield* fail(
          "invalidScope",
          "Gate script must reside inside a mounted Space directory.",
        );
      }
      return {
        realScriptPath,
        executable: (stat.mode & 0o111) !== 0,
      };
    },
  );

  const runWorkGate = Effect.fn("SilanDelegationService.runWorkGate")(
    function* (ownerOrAuthorize: WorkOwnerOrAuthorize, rawInput: SilanRunWorkGateInput) {
      const owner = yield* resolveOwner(ownerOrAuthorize);
      const input = yield* decodeRunGateInput(rawInput).pipe(
        Effect.mapError(() => fail("invalidInputs")),
      );

      const sanitizedTargetPaths: string[] = [];
      for (const rawTarget of input.targetPaths) {
        const canonical = canonicalWorkPath(rawTarget);
        if (canonical === undefined) {
          return yield* fail("invalidScope", `Invalid gate target path: ${rawTarget}`);
        }
        sanitizedTargetPaths.push(canonical);
      }

      const work = yield* readOwnedWork(owner, input.workId);
      if (work.status === "revoked") return yield* fail("notApproved");
      if (work.resource.kind !== "projectWorktree") {
        return yield* fail("gitHandoffUnavailable");
      }

      const row = yield* deps.latest(work.id);
      const result = row?.delegation.result;
      if (!row || !result) {
        return yield* fail("invalidResultState");
      }

      const recordedHandoff = result.gitHandoff;
      if (recordedHandoff && recordedHandoff.headCommit !== input.headCommit) {
        return yield* fail("headCommitMismatch");
      }

      const baseCommit = recordedHandoff?.baseCommit ?? work.resource.baseCommit;
      if (typeof deps.execution.collectWorkGitHandoff === "function") {
        const liveHandoff = yield* deps.execution
          .collectWorkGitHandoff({
            cwd: row.directory,
            baseCommit,
            ignoredPrefixes: [".t3-silan-inputs"],
          })
          .pipe(Effect.mapError(() => fail("gitHandoffUnavailable")));
        if (liveHandoff.collectionStatus === "failed") {
          return yield* fail("gitHandoffUnavailable");
        }
        if (liveHandoff.headCommit !== input.headCommit) {
          return yield* fail("headCommitMismatch");
        }
      }

      const { realScriptPath, executable } = yield* resolveAllowedScriptPath(
        owner,
        row.directory,
        input.scriptPath,
      );

      const requestedCredentials: Array<{
        readonly credentialId: SilanCredentialId;
        readonly envVar?: string;
      }> = [];
      const seenCredentialIds = new Set<string>();
      for (const binding of input.credentialBindings ?? []) {
        if (!seenCredentialIds.has(binding.credentialId)) {
          seenCredentialIds.add(binding.credentialId);
          requestedCredentials.push({
            credentialId: binding.credentialId,
            envVar: binding.envVar,
          });
        }
      }
      for (const credentialId of input.credentialIds ?? []) {
        if (!seenCredentialIds.has(credentialId)) {
          seenCredentialIds.add(credentialId);
          requestedCredentials.push({ credentialId });
        }
      }

      const resolvedCredentials: Array<{
        readonly envVar: string;
        readonly value: string;
        readonly name: string;
      }> = [];
      const seenEnvVars = new Set<string>();
      if (requestedCredentials.length > 0) {
        if (!deps.credentials) {
          return yield* fail("credentialDenied", "Credential store is unavailable.");
        }
        for (const req of requestedCredentials) {
          const resolved = yield* deps.credentials
            .resolveForExecution(owner, {
              credentialId: req.credentialId,
              spaceId: work.spaceId ?? null,
              target: "work",
              actorKind: "work",
              actorRef: work.id,
            })
            .pipe(
              Effect.mapError((err) =>
                err.reason === "revoked"
                  ? fail("credentialRevoked")
                  : fail("credentialDenied", err.message),
              ),
            );
          const envVar = req.envVar ?? resolved.credential.envVarName ?? undefined;
          if (!envVar) {
            return yield* fail(
              "invalidInputs",
              `Credential "${resolved.credential.name}" has no envVar binding.`,
            );
          }
          if (seenEnvVars.has(envVar)) {
            return yield* fail("invalidInputs", `Duplicate gate credential envVar: ${envVar}`);
          }
          seenEnvVars.add(envVar);
          resolvedCredentials.push({
            envVar,
            value: resolved.value,
            name: resolved.credential.name,
          });
        }
      }

      let tempDir: string | null = null;
      const createdFiles: string[] = [];

      const cleanupTempFiles = Effect.gen(function* () {
        for (const filePath of createdFiles) {
          yield* deps.fs.remove(filePath, { force: true }).pipe(Effect.ignore);
        }
        if (tempDir !== null) {
          yield* deps.fs.remove(tempDir, { recursive: true, force: true }).pipe(Effect.ignore);
        }
      });

      const startedAtMs = DateTime.toEpochMillis(yield* DateTime.now);
      const outcome = yield* Effect.gen(function* () {
        const extraEnv: Record<string, string> = {};
        if (resolvedCredentials.length > 0) {
          tempDir = yield* deps.fs
            .makeTempDirectory({ directory: NodeOS.tmpdir(), prefix: "silan-gate-" })
            .pipe(Effect.mapError(() => fail("failed", "Failed to create gate secret directory.")));
          yield* deps.fs.chmod(tempDir, 0o700).pipe(Effect.mapError(() => fail("failed")));
          for (const [index, entry] of resolvedCredentials.entries()) {
            const suffix = Buffer.from(yield* deps.random.randomBytes(8)).toString("hex");
            const filePath = deps.path.join(tempDir, `cred-${index}-${suffix}.secret`);
            createdFiles.push(filePath);
            yield* deps.fs
              .writeFileString(filePath, entry.value, { mode: 0o600 })
              .pipe(Effect.mapError(() => fail("failed", "Failed to stage gate secret file.")));
            yield* deps.fs.chmod(filePath, 0o600).pipe(Effect.mapError(() => fail("failed")));
            extraEnv[entry.envVar] = filePath;
          }
        }

        const directExecutable = !realScriptPath.endsWith(".sh") && executable;
        const command = directExecutable ? realScriptPath : "bash";
        const args = directExecutable
          ? sanitizedTargetPaths
          : [realScriptPath, ...sanitizedTargetPaths];

        return yield* runProcess({
          command,
          args,
          cwd: row.directory,
          env: {
            ...process.env,
            GATE_BASE: baseCommit,
            SILAN_WORK_ID: work.id,
            SILAN_WORK_HEAD_COMMIT: input.headCommit,
            SILAN_WORK_BASE_COMMIT: baseCommit,
            ...extraEnv,
          },
          timeoutMs: input.timeoutMs ?? DEFAULT_GATE_TIMEOUT_MS,
        });
      }).pipe(Effect.ensuring(cleanupTempFiles));

      const finishedAtMs = DateTime.toEpochMillis(yield* DateTime.now);
      const durationMs = Math.max(0, finishedAtMs - startedAtMs);

      const workSecrets =
        (work.credentialBindings?.length ?? 0) > 0
          ? yield* deps.loadRedactionSecrets(owner, work, row.delegation.threadId)
          : [];
      const redactionSecrets: RedactableSecret[] = [
        ...workSecrets,
        ...resolvedCredentials.map((item) => ({
          value: item.value,
          name: item.name,
        })),
      ];
      let redactedTail =
        redactionSecrets.length > 0
          ? redactCredentialValues(outcome.outputTail, redactionSecrets)
          : outcome.outputTail;
      if (tempDir !== null) {
        redactedTail = redactedTail.replaceAll(tempDir, "[REDACTED_GATE_TEMP]");
      }

      const allPassed = !outcome.timedOut && outcome.exitCode === 0 && outcome.sawAllPassedMarker;
      const summary = formatGateSummary(
        redactedTail,
        outcome.exitCode,
        durationMs,
        outcome.timedOut,
      );

      const recorded = yield* deps.recordWorkGateReceipt(owner, {
        workId: work.id,
        headCommit: input.headCommit,
        kind: input.kind,
        targetPaths: sanitizedTargetPaths,
        exitCode: outcome.exitCode,
        allPassed,
        summary,
      });

      return {
        receipt: recorded.receipt,
        durationMs,
        work: recorded.work,
      } satisfies SilanRunWorkGateResult;
    },
    Effect.catchTags({ SqlError: failed }),
  );

  return { runWorkGate };
}
