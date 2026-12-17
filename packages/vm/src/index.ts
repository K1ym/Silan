import type { ActionDescriptor, CapToken, Microkernel, ResourceDim } from "../../kernel/src/index.ts";
import { attenuateCap, capAllows } from "../../kernel/src/index.ts";

export type TaintLevel = "L_public" | "L_secret";

export function joinTaint(a: TaintLevel, b: TaintLevel): TaintLevel {
  return a === "L_secret" || b === "L_secret" ? "L_secret" : "L_public";
}

export interface TaggedValue<T = unknown> {
  value: T;
  taint: TaintLevel;
}

export interface LowViewEvent {
  viewCursor: number;
  tag: string;
  payload: unknown;
}

export interface ExecContext {
  kernel: Microkernel;
  cap: CapToken;
  pcTaint: TaintLevel;
  rootFuelRemaining: { value: number };
  lowEvents: LowViewEvent[];
  allEvents: Array<{ globalCursor: number; taint: TaintLevel; tag: string; payload: unknown }>;
  cancelled: { value: boolean };
  dispatchedEffectIds: string[];
}

export function createExecContext(kernel: Microkernel, cap: CapToken, rootFuel = 64): ExecContext {
  return {
    kernel,
    cap,
    pcTaint: "L_public",
    rootFuelRemaining: { value: rootFuel },
    lowEvents: [],
    allEvents: [],
    cancelled: { value: false },
    dispatchedEffectIds: [],
  };
}

export function emitObservedEvent(ctx: ExecContext, tag: string, payload: unknown, dataTaint: TaintLevel): void {
  const effectiveTaint = joinTaint(ctx.pcTaint, dataTaint);
  const globalCursor = ctx.allEvents.length + 1;
  ctx.allEvents.push({ globalCursor, taint: effectiveTaint, tag, payload });
  // Low-privilege view uses its own monotonic cursor so hidden events never create cursor gaps.
  if (effectiveTaint === "L_public") {
    ctx.lowEvents.push({ viewCursor: ctx.lowEvents.length + 1, tag, payload });
  }
}

export type Program<T = unknown> = (ctx: ExecContext) => Promise<TaggedValue<T>>;

export function pure<T>(value: T, taint: TaintLevel = "L_public"): Program<T> {
  return async (ctx) => ({ value, taint: joinTaint(ctx.pcTaint, taint) });
}

export function invoke<T>(
  action: ActionDescriptor,
  fn: (ctx: ExecContext) => Promise<TaggedValue<T>>,
  opts?: { cost?: Partial<Record<ResourceDim, number>> },
): Program<T> {
  return async (ctx) => {
    if (ctx.cancelled.value) throw new Error("FiberCancelled");
    if (ctx.rootFuelRemaining.value <= 0) throw new Error("FuelExhausted");
    ctx.rootFuelRemaining.value -= 1;

    ctx.kernel.checkClockOrTrap();
    if (!capAllows(ctx.cap, action, ctx.kernel.clock.bootNowMs(), ctx.kernel.getAuthorityEpoch())) {
      throw new Error(`InvokeCapDenied: ${action.right}@${action.target}`);
    }

    const out = await fn(ctx);
    const mergedTaint = joinTaint(ctx.pcTaint, out.taint);
    emitObservedEvent(ctx, `invoke:${action.right}`, { target: action.target, cost: opts?.cost ?? {} }, mergedTaint);
    return { value: out.value, taint: mergedTaint };
  };
}

export function seq<A, B>(first: Program<A>, next: (a: TaggedValue<A>) => Program<B>): Program<B> {
  return async (ctx) => {
    const a = await first(ctx);
    return next(a)({ ...ctx, pcTaint: joinTaint(ctx.pcTaint, a.taint) });
  };
}

export function branch<T>(cond: Program<boolean>, onTrue: Program<T>, onFalse: Program<T>): Program<T> {
  return async (ctx) => {
    const c = await cond(ctx);
    const branchCtx: ExecContext = { ...ctx, pcTaint: joinTaint(ctx.pcTaint, c.taint) };
    const res = c.value ? await onTrue(branchCtx) : await onFalse(branchCtx);
    return { value: res.value, taint: joinTaint(branchCtx.pcTaint, res.taint) };
  };
}

export function parReduce<A, R>(branches: Array<Program<A>>, reduce: (results: Array<TaggedValue<A>>) => R): Program<R> {
  return async (ctx) => {
    const settled = await Promise.allSettled(branches.map((b) => b({ ...ctx })));
    const values: Array<TaggedValue<A>> = [];
    let firstErr: unknown = null;
    for (const s of settled) {
      if (s.status === "fulfilled") values.push(s.value);
      else if (!firstErr) firstErr = s.reason;
    }
    if (firstErr) {
      ctx.cancelled.value = true;
      for (const eid of ctx.dispatchedEffectIds) ctx.kernel.cancelEffect(eid);
      throw firstErr;
    }
    let mergedTaint = ctx.pcTaint;
    for (const v of values) mergedTaint = joinTaint(mergedTaint, v.taint);
    return { value: reduce(values), taint: mergedTaint };
  };
}

export function awaitWake<T>(
  fiberId: string,
  generation: number,
  programHash: string,
  kekId: string,
  onResume: Program<T>,
): Program<T> {
  return async (ctx) => {
    ctx.kernel.suspendFiber(fiberId, generation, programHash);
    const wake = ctx.kernel.claimAndValidateWake({
      fiberId,
      generation,
      workerId: "vm-local",
      currentProgramHash: programHash,
      cap: ctx.cap,
      kekId,
    });
    if (!wake.ok) throw new Error(`WakeRejected:${wake.state}:${wake.reason ?? ""}`);
    return onResume(ctx);
  };
}

export function loopBounded<S>(
  maxIters: number,
  init: S,
  step: (state: S, iter: number) => Program<{ done: boolean; next: S }>,
): Program<S> {
  return async (ctx) => {
    let cur = init;
    let taint = ctx.pcTaint;
    for (let i = 0; i < maxIters; i++) {
      if (ctx.rootFuelRemaining.value <= 0) throw new Error("FuelExhausted");
      ctx.rootFuelRemaining.value -= 1;
      const out = await step(cur, i)({ ...ctx, pcTaint: taint });
      taint = joinTaint(taint, out.taint);
      cur = out.value.next;
      if (out.value.done) break;
    }
    return { value: cur, taint };
  };
}

export function handleTighten<T>(tightenedSpec: Omit<CapToken, "parentId">, body: Program<T>): Program<T> {
  return async (ctx) => body({ ...ctx, cap: attenuateCap(ctx.cap, tightenedSpec) });
}

export interface ShadowTapResult {
  executed: boolean;
  blockedReason?: string;
  shadowRecordId?: string;
}

/**
 * Non-blocking ShadowTap detached from parReduce:
 * strips {Export, Propose, Commit}, blocks remote egress on L_secret, and reuses source DEK_i.
 */
export function runShadowTap(params: {
  kernel: Microkernel;
  parentCap: CapToken;
  shadowPortId: string;
  sourceRecordId: string;
  compartment: string;
  taint: TaintLevel;
  idleBudgetAvail: number;
  deriveText: () => Promise<string>;
}): { promise: Promise<ShadowTapResult> } {
  const shadowCap = attenuateCap(params.parentCap, {
    ...params.parentCap,
    id: `${params.parentCap.id}:shadow`,
    allowedActions: params.parentCap.allowedActions.filter((a) => a.right === "ReadTelemetry" || a.right === "ReadPlain"),
  });

  const promise = (async (): Promise<ShadowTapResult> => {
    if (params.idleBudgetAvail <= 0) return { executed: false, blockedReason: "IdleBudgetZero-Skipped" };
    const port = params.kernel.getPort(params.shadowPortId);
    if (port.externalEgress && params.taint === "L_secret") {
      const canExport = capAllows(
        shadowCap,
        { right: "Export", target: port.id, purpose: "shadow_eval", worldScope: "real" },
        params.kernel.clock.bootNowMs(),
        params.kernel.getAuthorityEpoch(),
      );
      if (!canExport) return { executed: false, blockedReason: "CapDenied:ShadowExternalEgressBlocked" };
    }
    const derived = await params.deriveText();
    const shadowRecordId = `shadow-${params.sourceRecordId}-${Date.now()}`;
    params.kernel.appendRecord({
      id: shadowRecordId,
      compartment: params.compartment,
      worldScope: "real",
      modality: "Is",
      provenance: "inferred",
      portId: port.id,
      plaintext: derived,
      sensitive: true,
      reuseDekFromRecordId: params.sourceRecordId,
      deps: [{ targetId: params.sourceRecordId, kind: "causal" }],
    });
    return { executed: true, shadowRecordId };
  })();

  return { promise };
}
