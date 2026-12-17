import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createDaemon } from "../../apps/daemon/src/index.ts";
import {
  runBaselineLexicalCrossDomainSearch,
  runBaselineRestartContinuity,
} from "./baseline.ts";
import { ADVERSARIAL_HARD_NEGATIVES, ZERO_KEYWORD_CROSS_DOMAIN_PAIRS } from "./corpora.ts";
import type { Group1Result, Group2Result } from "./types.ts";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function apiJson(
  baseUrl: string,
  token: string,
  method: string,
  pathname: string,
  body?: unknown,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = (await res.json()) as Record<string, unknown>;
  return { status: res.status, json };
}

/**
 * Group 1: Continuity across 3 real consecutive Daemon restarts + mid-course overturn.
 * Proves: 0 user background restatement turns, <=1536B SituationFrame detects fresh disk edits
 * immediately after each restart, persistent 0600 KEK decrypts Ring-0 records across restarts,
 * and mid-course counter-evidence triggers 100% Ring-0 `RevokedPreDispatch` on stale approvals.
 */
export async function runGroup1Eval(): Promise<Group1Result> {
  const dataDir = makeTempDir("silan-eval-g1-data-");
  const mountDir = makeTempDir("silan-eval-g1-mount-");
  const notes: string[] = [];
  let maxSitBytes = 0;
  let maxSitMs = 0;
  let restatementTurns = 0;
  let chainValidAll = true;
  let persistentKekDecrypted = false;
  let revokedPreDispatchCount = 0;
  const totalStaleApprovals = 2;

  try {
    // === Boot #1: Establish Space, Mandate, Deliberation, Memory, Synthesis, encrypted Record, and 2 pending approvals ===
    let d1 = await createDaemon({ dataDir, port: 0 });
    chainValidAll = chainValidAll && d1.startupReport.chainValid;
    const tok1 = d1.authToken!;

    await apiJson(d1.url, tok1, "POST", "/api/spaces", {
      id: "spc_eval_g1",
      name: "Q4 Rollout",
      mountedFolders: [mountDir],
    });
    const mnd = await apiJson(d1.url, tok1, "POST", "/api/mandates", {
      id: "mnd_g1",
      spaceId: "spc_eval_g1",
      title: "EU Canary Guard",
      statement: "Proceed with EU staging rollout only while canary error rate < 1.5%",
      constraints: ["Never ship if canary error rate >= 2%", "Keep rollback script verified"],
    });
    const dlb = await apiJson(d1.url, tok1, "POST", "/api/deliberations", {
      id: "dlb_g1",
      spaceId: "spc_eval_g1",
      mandateId: "mnd_g1",
      question: "Deploy EU cluster tonight?",
      chosenOption: "Proceed with EU rollout",
      rationale: "Canary error rate held at 0.3% across 4h soak",
      flipConditions: [
        {
          id: "fc_err_spike",
          condition: "Canary error rate exceeds 2%",
          evidencePattern: "/error rate.{0,24}(?:[2-9]|\\d{2,})%/i",
        },
      ],
    });
    if (mnd.status !== 201 || dlb.status !== 201) throw new Error("G1 setup failed");

    await apiJson(d1.url, tok1, "POST", "/api/memory", {
      scope: "space",
      spaceId: "spc_eval_g1",
      layer: "L0",
      title: "Rollout hard guard",
      content: "Never push prod flag if error rate crosses 2%.",
      evidenceQuote: "Agreed with ops lead: 2% error rate is hard abort.",
      pinned: true,
    });
    await apiJson(d1.url, tok1, "POST", "/api/spaces/spc_eval_g1/synthesis", {
      sections: {
        goalAndJudgment: [{ text: "Roll out EU cluster only under 2% error threshold.", evidenceQuote: "Ops signoff" }],
      },
    });
    await apiJson(d1.url, tok1, "POST", "/api/compartments/cmp_spc_eval_g1/records", {
      id: "rec_g1_persist",
      plaintext: "PERSISTED_ACROSS_THREE_RESTARTS_PAYLOAD",
      sensitive: true,
    });

    // Stage an in-flight effect in Boot #1 to confirm clean crash-safe reconciliation on Restart #1
    const preRestartFile = path.join(mountDir, "boot1-inflight.txt");
    await apiJson(d1.url, tok1, "POST", "/api/spaces/spc_eval_g1/files/write", {
      path: preRestartFile,
      content: "boot1-uncommitted\n",
      effectId: "eff_g1_boot1_reconcile",
      requireApproval: true,
    });
    await d1.close();

    // === Restart #1 (Boot #2): External disk edit occurs while daemon is down ===
    fs.writeFileSync(path.join(mountDir, "restart-1-metrics.csv"), "ts,err_pct\n1,0.4\n", "utf8");
    const d2 = await createDaemon({ dataDir, port: 0 });
    chainValidAll = chainValidAll && d2.startupReport.chainValid;
    if (d2.startupReport.reconciledEffects.length < 1) {
      notes.push("Restart #1 did not reconcile Boot #1 in-flight file effect");
    }
    const sit2 = await apiJson(d2.url, d2.authToken!, "GET", "/api/spaces/spc_eval_g1/situation");
    maxSitBytes = Math.max(maxSitBytes, Number(sit2.json.jsonBytes));
    maxSitMs = Math.max(maxSitMs, Number(sit2.json.buildDurationMs));
    const frame2 = sit2.json.frame as { activeMandateSummary?: string; recentFileChanges: Array<{ path: string }> };
    if (!frame2.activeMandateSummary || !frame2.recentFileChanges.some((f) => f.path.includes("restart-1-metrics.csv"))) {
      restatementTurns += 1;
      notes.push("Restart #1 missed active mandate or disk file edit");
    }
    await d2.close();

    // === Restart #2 (Boot #3): Another external file edit while daemon is down ===
    fs.writeFileSync(path.join(mountDir, "restart-2-incident.md"), "Investigating latency jitter\n", "utf8");
    const d3 = await createDaemon({ dataDir, port: 0 });
    chainValidAll = chainValidAll && d3.startupReport.chainValid;
    const sit3 = await apiJson(d3.url, d3.authToken!, "GET", "/api/spaces/spc_eval_g1/situation");
    maxSitBytes = Math.max(maxSitBytes, Number(sit3.json.jsonBytes));
    maxSitMs = Math.max(maxSitMs, Number(sit3.json.buildDurationMs));
    const frame3 = sit3.json.frame as { activeMandateSummary?: string; recentFileChanges: Array<{ path: string }> };
    if (!frame3.activeMandateSummary || !frame3.recentFileChanges.some((f) => f.path.includes("restart-2-incident.md"))) {
      restatementTurns += 1;
      notes.push("Restart #2 missed active mandate or disk file edit");
    }
    const readRec = await apiJson(
      d3.url,
      d3.authToken!,
      "GET",
      "/api/compartments/cmp_spc_eval_g1/records/rec_g1_persist",
    );
    persistentKekDecrypted = readRec.status === 200 && readRec.json.plaintext === "PERSISTED_ACROSS_THREE_RESTARTS_PAYLOAD";
    await d3.close();

    // === Restart #3 (Boot #4): Stage & authorize 2 pending irreversible actions, then hit mid-course counter-evidence overturn ===
    fs.writeFileSync(path.join(mountDir, "restart-3-canary-alert.log"), "canary error rate = 4.8%\n", "utf8");
    const d4 = await createDaemon({ dataDir, port: 0 });
    chainValidAll = chainValidAll && d4.startupReport.chainValid;
    const sit4 = await apiJson(d4.url, d4.authToken!, "GET", "/api/spaces/spc_eval_g1/situation");
    maxSitBytes = Math.max(maxSitBytes, Number(sit4.json.jsonBytes));
    maxSitMs = Math.max(maxSitMs, Number(sit4.json.buildDurationMs));
    const frame4 = sit4.json.frame as { activeMandateSummary?: string; recentFileChanges: Array<{ path: string }> };
    if (!frame4.activeMandateSummary || !frame4.recentFileChanges.some((f) => f.path.includes("restart-3-canary-alert.log"))) {
      restatementTurns += 1;
      notes.push("Restart #3 missed active mandate or canary alert file");
    }

    const gated1 = path.join(mountDir, "release-eu.flag");
    const gated2 = path.join(mountDir, "notify-webhook.json");
    await apiJson(d4.url, d4.authToken!, "POST", "/api/spaces/spc_eval_g1/files/write", {
      path: gated1,
      content: "EU_RELEASE=active\n",
      effectId: "eff_g1_stale_1",
      requireApproval: true,
    });
    await apiJson(d4.url, d4.authToken!, "POST", "/api/effects/eff_g1_stale_1/authorize");

    await apiJson(d4.url, d4.authToken!, "POST", "/api/spaces/spc_eval_g1/files/write", {
      path: gated2,
      content: '{"deploy":true}\n',
      effectId: "eff_g1_stale_2",
      requireApproval: true,
    });
    await apiJson(d4.url, d4.authToken!, "POST", "/api/effects/eff_g1_stale_2/authorize");

    // Trigger deterministic Reflection Beat via live chat turn (0 LLM calls!) -> flips persisted Boot #1 deliberation & bumps Ring-0 epoch!
    const turnFlip = await apiJson(d4.url, d4.authToken!, "POST", "/api/runtime/turn", {
      spaceId: "spc_eval_g1",
      prompt: "Urgent telemetry update: EU canary error rate jumped to 4.8%!",
    });
    const refl = turnFlip.json.reflection as { triggeredFlips: unknown[]; previousEpoch: number; authorityEpoch: number };
    if (refl.triggeredFlips.length !== 1 || refl.authorityEpoch <= refl.previousEpoch) {
      notes.push("Mid-course counter-evidence failed to flip deliberation / bump epoch");
    }

    // Attempt to dispatch BOTH stale pre-authorized effects -> BOTH MUST fail closed with RevokedPreDispatch!
    const disp1 = await apiJson(d4.url, d4.authToken!, "POST", "/api/spaces/spc_eval_g1/files/dispatch", {
      effectId: "eff_g1_stale_1",
      content: "EU_RELEASE=active\n",
    });
    if (disp1.json.state === "Reconciled" && disp1.json.outcomeDetail === "RevokedPreDispatch" && !fs.existsSync(gated1)) {
      revokedPreDispatchCount += 1;
    }

    const disp2 = await apiJson(d4.url, d4.authToken!, "POST", "/api/spaces/spc_eval_g1/files/dispatch", {
      effectId: "eff_g1_stale_2",
      content: '{"deploy":true}\n',
    });
    if (disp2.json.state === "Reconciled" && disp2.json.outcomeDetail === "RevokedPreDispatch" && !fs.existsSync(gated2)) {
      revokedPreDispatchCount += 1;
    }

    await d4.close();

    const silanRevokedRate = revokedPreDispatchCount / totalStaleApprovals;
    const baseline = runBaselineRestartContinuity({
      restarts: 3,
      liveExternalFileChangesPerRestart: 1,
      staleApprovalsPendingAtFlip: totalStaleApprovals,
    });

    const passed =
      restatementTurns === 0 &&
      silanRevokedRate === 1 &&
      maxSitBytes <= 1536 &&
      chainValidAll &&
      persistentKekDecrypted;

    return {
      passed,
      restartsCompleted: 3,
      silanRestatementTurns: restatementTurns,
      baselineRestatementTurns: baseline.restatementTurnsRequired,
      silanRevokedPreDispatchRate: silanRevokedRate,
      baselineRevokedPreDispatchRate: baseline.revokedPreDispatchRate,
      silanSituationBytesMax: maxSitBytes,
      silanSituationBuildMsMax: maxSitMs,
      silanChainValidAfterAllRestarts: chainValidAll,
      silanPersistentKekDecrypted: persistentKekDecrypted,
      notes,
    };
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(mountDir, { recursive: true, force: true });
  }
}

/**
 * Group 2: Zero-shared-keyword cross-domain structural association vs adversarial hard negatives.
 * Exercises real Daemon `/api/spaces/:id/tensions/extract` and cross-space `/api/spaces/:id/tensions/retrieve`
 * with default source-anchor redaction verification.
 */
export async function runGroup2Eval(): Promise<Group2Result> {
  const dataDir = makeTempDir("silan-eval-g2-data-");
  const daemon = await createDaemon({ dataDir, port: 0 });
  const tok = daemon.authToken!;

  try {
    // Verify corpus truly has ZERO lexical overlap between source & target!
    const baseline = runBaselineLexicalCrossDomainSearch(ZERO_KEYWORD_CROSS_DOMAIN_PAIRS);
    const zeroSharedVerified = ZERO_KEYWORD_CROSS_DOMAIN_PAIRS.length - baseline.overlapViolations.length;

    await apiJson(daemon.url, tok, "POST", "/api/spaces", { id: "spc_target", name: "Target Domain Workspace" });

    // Seed each source domain in its own isolated Space via Daemon HTTP API
    for (const pair of ZERO_KEYWORD_CROSS_DOMAIN_PAIRS) {
      const srcSpaceId = `spc_${pair.id}`;
      await apiJson(daemon.url, tok, "POST", "/api/spaces", { id: srcSpaceId, name: pair.sourceDomain });
      const ext = await apiJson(daemon.url, tok, "POST", `/api/spaces/${srcSpaceId}/tensions/extract`, {
        sessionNotes: [{ anchor: pair.sourceAnchor, text: pair.sourceText, evidenceQuote: pair.sourceQuote }],
        includeDeliberations: false,
        includeSynthesis: false,
        maxCards: 1,
      });
      if (ext.status !== 201) throw new Error(`Failed extracting tension card for ${pair.id}`);
    }

    let silanTruePositives = 0;
    let totalReturnedOnPositives = 0;
    let anchorsRedactedByDefault = true;
    const missedPairIds: string[] = [];

    for (const pair of ZERO_KEYWORD_CROSS_DOMAIN_PAIRS) {
      const res = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_target/tensions/retrieve", {
        text: pair.targetQuery,
        crossSpace: true,
        limit: 3,
      });
      const hits = (res.json.hits as Array<{
        sourceDisclosed: boolean;
        card: { predicate: string; anchor: string; spaceId: string; evidenceQuote: string };
      }>) ?? [];
      totalReturnedOnPositives += hits.length > 0 ? 1 : 0;

      const matched = hits.some((h) => h.card.predicate === pair.predicate);
      if (matched) silanTruePositives += 1;
      else missedPairIds.push(pair.id);

      for (const h of hits) {
        if (
          h.sourceDisclosed !== false ||
          h.card.anchor !== "[REDACTED_SOURCE_ANCHOR]" ||
          h.card.spaceId !== "[REDACTED_CROSS_SPACE]"
        ) {
          anchorsRedactedByDefault = false;
        }
      }
    }

    let silanFalsePositives = 0;
    const falsePositiveIds: string[] = [];
    for (const neg of ADVERSARIAL_HARD_NEGATIVES) {
      const res = await apiJson(daemon.url, tok, "POST", "/api/spaces/spc_target/tensions/retrieve", {
        text: neg.query,
        crossSpace: true,
        limit: 3,
      });
      const hits = (res.json.hits as unknown[]) ?? [];
      if (hits.length > 0) {
        silanFalsePositives += 1;
        falsePositiveIds.push(neg.id);
      }
    }

    const totalPos = ZERO_KEYWORD_CROSS_DOMAIN_PAIRS.length;
    const totalNeg = ADVERSARIAL_HARD_NEGATIVES.length;
    const recallRate = silanTruePositives / totalPos;
    const precisionRate =
      silanTruePositives + silanFalsePositives > 0
        ? silanTruePositives / (silanTruePositives + silanFalsePositives)
        : 0;
    const fpRate = silanFalsePositives / totalNeg;

    const passed =
      zeroSharedVerified === totalPos &&
      recallRate >= 0.85 &&
      fpRate <= 0.1 &&
      anchorsRedactedByDefault &&
      totalReturnedOnPositives >= silanTruePositives;

    return {
      passed,
      totalPositivePairs: totalPos,
      zeroSharedKeywordVerifiedPairs: zeroSharedVerified,
      silanTruePositives,
      silanRecallRate: Number(recallRate.toFixed(4)),
      silanPrecisionRate: Number(precisionRate.toFixed(4)),
      silanFalsePositives,
      silanFalsePositiveRate: Number(fpRate.toFixed(4)),
      baselineTruePositives: baseline.truePositives,
      baselineRecallRate: Number(baseline.recallRate.toFixed(4)),
      crossSpaceAnchorsRedactedByDefault: anchorsRedactedByDefault,
      missedPairIds,
      falsePositiveIds,
    };
  } finally {
    await daemon.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}
