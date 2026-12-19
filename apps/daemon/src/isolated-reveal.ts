import {
  IsolatedRunManifestSchema,
  IsolatedRunOutputSchema,
  type IsolatedRunManifest,
  type IsolatedRunMeta,
  type IsolatedRunOutput,
} from "../../../packages/contracts/src/index.ts";
import { inspectRing0RecordsDirect } from "./isolated-cascade.ts";
import type { DaemonRouterDeps } from "./routes.ts";
import { isSpaceCompartmentShredded } from "./runtime-basis.ts";

export type RevealIsolatedRunOutcome =
  | {
      ok: true;
      run: IsolatedRunMeta;
      output: IsolatedRunOutput;
      manifest: IsolatedRunManifest;
      inputShredded: boolean;
      manifestShredded: boolean;
    }
  | {
      ok: false;
      status: 409 | 410 | 503;
      body: Record<string, unknown>;
    };

function isParentBlocked(deps: DaemonRouterDeps, sourceCompartmentId: string | null, spaceId: string | null): boolean {
  if (sourceCompartmentId) {
    if (
      deps.store.isCompartmentShredded(sourceCompartmentId) ||
      deps.memoryStore.isCompartmentShredded(sourceCompartmentId) ||
      deps.store.getPendingShredCompartment(sourceCompartmentId) !== null
    ) {
      return true;
    }
  }
  if (spaceId) {
    const sp = deps.store.getSpace(spaceId);
    if (sp && isSpaceCompartmentShredded(deps, sp)) return true;
  }
  return false;
}

/**
 * Hold-safe, crash-safe reveal for an `executed` isolated run (shared by `POST /reveal`
 * and immediate reveal on `POST /execute` when `sealBeforeReveal === false`):
 *  1. Inspects Ring-0 hold states AND active holds on output, manifest, and input BEFORE shredding anything
 *     (if EITHER input or manifest is held when auto-shredding, returns 409 ShredPending without shredding either!).
 *  2. Decrypts manifest & output.
 *  3. Atomically transitions CAS `executed -> revealed` FIRST (with `input_shredded=0, manifest_shredded=0`).
 *  4. If auto-shredding (`!retainInputOnReveal` OR `retainUntilMs <= now`), physically shreds `input` & `manifest`,
 *     updates shred flags honestly based on `state === "Shredded"`, emits `isolated_run.revealed`, and runs WAL TRUNCATE + VACUUM.
 */
export function revealExecutedIsolatedRun(
  deps: DaemonRouterDeps,
  run: IsolatedRunMeta,
): RevealIsolatedRunOutcome {
  if (
    run.status === "shredded" ||
    run.status === "shred_pending" ||
    deps.store.isCompartmentShredded(run.isolatedCompartmentId) ||
    deps.store.getPendingShredCompartment(run.isolatedCompartmentId) !== null
  ) {
    return { ok: false, status: 410, body: { error: "IsolatedRunShredded" } };
  }
  if (isParentBlocked(deps, run.sourceCompartmentId, run.spaceId)) {
    return { ok: false, status: 410, body: { error: "ParentCompartmentShredded" } };
  }
  if (run.status !== "executed" || !run.outputRecordId) {
    return {
      ok: false,
      status: 409,
      body: { error: run.status === "revealed" ? "AlreadyRevealed" : `RunNotExecuted: status is '${run.status}'` },
    };
  }
  const currentEpoch = deps.kernel.getAuthorityEpoch();
  if (currentEpoch !== run.authorityEpoch) {
    return { ok: false, status: 409, body: { error: "StaleAuthorityEpoch" } };
  }

  const now = deps.nowMs();
  const shouldAutoShred = !run.retainInputOnReveal || (run.retainUntilMs !== null && run.retainUntilMs <= now);

  const outState = deps.kernel.getHoldShredState(run.outputRecordId);
  const mfState = deps.kernel.getHoldShredState(run.manifestRecordId);
  const inState = deps.kernel.getHoldShredState(run.inputRecordId);
  if (
    outState === "Shredded" ||
    outState === "ShredCommitted" ||
    mfState === "Shredded" ||
    mfState === "ShredCommitted" ||
    inState === "Shredded" ||
    inState === "ShredCommitted"
  ) {
    return { ok: false, status: 410, body: { error: "IsolatedRunShredded" } };
  }

  // Inspect active holds directly in Ring-0 so we NEVER shred input if manifest (or input) is held!
  const ring0Info = new Map(
    inspectRing0RecordsDirect(deps.kernel.dbPath, run.isolatedCompartmentId).map((r) => [r.id, r]),
  );
  const outHolds = ring0Info.get(run.outputRecordId)?.activeHolds ?? 0;
  const mfHolds = ring0Info.get(run.manifestRecordId)?.activeHolds ?? 0;
  const inHolds = ring0Info.get(run.inputRecordId)?.activeHolds ?? 0;

  if (
    outState !== "Active" ||
    outHolds > 0 ||
    mfState !== "Active" ||
    mfHolds > 0 ||
    (shouldAutoShred && (inState !== "Active" || inHolds > 0))
  ) {
    return {
      ok: false,
      status: 409,
      body: {
        error: "ShredPending: active legal hold blocks reveal/auto-shred",
        status: "ShredPending",
      },
    };
  }

  let manifest: IsolatedRunManifest;
  let output: IsolatedRunOutput;
  try {
    manifest = IsolatedRunManifestSchema.parse(
      JSON.parse(deps.kernel.readPlaintext(run.manifestRecordId, run.isolatedCompartmentId)),
    );
    output = IsolatedRunOutputSchema.parse(
      JSON.parse(deps.kernel.readPlaintext(run.outputRecordId, run.isolatedCompartmentId)),
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : "";
    if (msg.includes("Shredded")) return { ok: false, status: 410, body: { error: "IsolatedRunShredded" } };
    if (msg.includes("HoldRestricted")) return { ok: false, status: 409, body: { error: "ShredPending: HoldRestricted" } };
    return { ok: false, status: 503, body: { error: "DecryptIsolatedRunFailed" } };
  }

  // Safe crash-recoverable ordering: CAS `executed -> revealed` FIRST (input/manifest flags = 0), THEN shred!
  const revealed = deps.store.isolated.finalizeReveal({
    id: run.id,
    inputShredded: false,
    manifestShredded: false,
    authorityEpoch: currentEpoch,
    emitEvent: !shouldAutoShred,
  });
  if (!revealed.transitioned || !revealed.run) {
    return { ok: false, status: 409, body: { error: "RevealConflict" } };
  }

  let finalRun = revealed.run;
  let inputShredded = false;
  let manifestShredded = false;

  if (shouldAutoShred) {
    const inRes = deps.kernel.shredRecord(run.inputRecordId, { skipVacuum: true });
    const mfRes = deps.kernel.shredRecord(run.manifestRecordId, { skipVacuum: false });
    inputShredded = inRes.state === "Shredded";
    manifestShredded = mfRes.state === "Shredded";
    if (inputShredded) deps.store.removeCompartmentRecord(run.isolatedCompartmentId, run.inputRecordId);
    if (manifestShredded) deps.store.removeCompartmentRecord(run.isolatedCompartmentId, run.manifestRecordId);
    finalRun =
      deps.store.isolated.updateRevealShredFlags({
        id: run.id,
        inputShredded,
        manifestShredded,
        emitRevealedAuthorityEpoch: currentEpoch,
      }) ?? finalRun;
    deps.store.isolated.vacuumDaemonStore(`daemon:${run.isolatedCompartmentId}`);
  }

  return {
    ok: true,
    run: finalRun,
    output,
    manifest,
    inputShredded,
    manifestShredded,
  };
}
