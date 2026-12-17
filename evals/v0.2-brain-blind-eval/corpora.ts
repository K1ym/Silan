import type { CrossDomainPair, HardNegativeDistractor } from "./types.ts";

/**
 * 12 anonymized multi-domain zero-shared-keyword structural analogy pairs
 * modeled after real `lev` (personal/ops/research) + `silan-hq` (architecture/governance) domains.
 * Verified programmatically in Group 2 to share ZERO non-stopword content keywords between source & target.
 */
export const ZERO_KEYWORD_CROSS_DOMAIN_PAIRS: readonly CrossDomainPair[] = [
  {
    id: "pair_01_bottleneck",
    predicate: "bottleneck_shift_after_optimization",
    sourceDomain: "warehouse-fulfillment",
    sourceAnchor: "packaging-belt-review",
    sourceText:
      "Accelerated robotic carton sealing simply clogged pallet inspection downstream without lifting daily shipments.",
    sourceQuote: "Carton sealing doubled, yet downstream pallet inspection clogged immediately.",
    targetDomain: "toll-highway-ops",
    targetQuery:
      "Widening commuter lanes sped up morning bridges while the next unscaled ferry dock cannot keep up and traffic backed up.",
  },
  {
    id: "pair_02_proxy",
    predicate: "proxy_metric_vs_true_objective",
    sourceDomain: "education-curriculum",
    sourceAnchor: "semester-assessment-review",
    sourceText:
      "Students cramming for standardized exam scores hurt genuine comprehension once pupils game the leaderboard.",
    sourceQuote: "Cramming boosted exam scores while eroding genuine comprehension.",
    targetDomain: "support-desk-ops",
    targetQuery:
      "Chasing vanity quota KPI numbers degrades customer value as clerks optimize the number instead of solving real outcomes.",
  },
  {
    id: "pair_03_sunk_cost",
    predicate: "sunk_cost_vs_option_value",
    sourceDomain: "film-production",
    sourceAnchor: "reshoots-postmortem",
    sourceText:
      "Clinging to already invested studio sets traps producers in a sinking boat and forfeits a cheaper script pivot.",
    sourceQuote: "Prior outlay on studio sets kept us from cutting losses on Act 3.",
    targetDomain: "restaurant-menu",
    targetQuery:
      "Throwing good money after bad because we spent months on pastry equipment prevents quitting and walking away to higher-margin lunch.",
  },
  {
    id: "pair_04_speed_reversibility",
    predicate: "speed_vs_reversibility",
    sourceDomain: "commercial-lease",
    sourceAnchor: "office-signing-memo",
    sourceText:
      "Rushing a five-year permanent commitment destroys rollback flexibility once we cross that one-way door.",
    sourceQuote: "Expediting the lease created lock-in we cannot unwind cheaply.",
    targetDomain: "surgical-triage",
    targetQuery:
      "Moving faster into an irreversible amputation sacrifices the ability to take back mistakes compared to reversible bracing.",
  },
  {
    id: "pair_05_precision_recall",
    predicate: "precision_vs_recall",
    sourceDomain: "airport-screening",
    sourceAnchor: "checkpoint-calibration",
    sourceText:
      "Tightening metal-detector alarm strictness cuts spurious alerts at the cost of missing dangerous items that slip past.",
    sourceQuote: "Stricter checkpoint filter lowered spurious alarms yet let two real items slip past.",
    targetDomain: "fraud-review",
    targetQuery:
      "Raising transaction precision to cut alert fatigue sacrifices recall and overlooks genuine threat rings.",
  },
  {
    id: "pair_06_privacy_utility",
    predicate: "privacy_vs_utility",
    sourceDomain: "clinical-telehealth",
    sourceAnchor: "symptom-journal-policy",
    sourceText:
      "Gathering intimate patient diaries improves diagnostic personalization while expanding confidentiality exposure.",
    sourceQuote: "Finer patient diaries helped diagnosis yet expanded personal data exposure.",
    targetDomain: "smart-thermostat",
    targetQuery:
      "Tracking granular home occupancy traces boosts convenience and analytics at the expense of severe privacy leakage.",
  },
  {
    id: "pair_07_short_term_debt",
    predicate: "short_term_relief_vs_long_term_debt",
    sourceDomain: "household-finance",
    sourceAnchor: "cashflow-bridge-note",
    sourceText:
      "Taking a payday loan eases immediate grocery pressure while compounding chronic interest debt later.",
    sourceQuote: "Payday bridge gave temporary relief that compounded into chronic burden.",
    targetDomain: "roof-maintenance",
    targetQuery:
      "Slapping a hasty plaster band-aid onto leaking rafters gives a quick fix that worsens structural damage and future cost.",
  },
  {
    id: "pair_08_silent_drift",
    predicate: "silent_drift_vs_explicit_invalidation",
    sourceDomain: "alpine-navigation",
    sourceAnchor: "trail-bulletin-2026",
    sourceText:
      "Following outdated printed trail maps without re-verifying winter rockslides led hikers astray on obsolete routes.",
    sourceQuote: "Unnoticed route changes quietly diverged from our printed trail brochure.",
    targetDomain: "vendor-approval",
    targetQuery:
      "Acting on stale cached assumptions without explicit invalidation or revoking zombie approvals causes execution on expired terms.",
  },
  {
    id: "pair_09_fail_closed",
    predicate: "fail_closed_vs_fail_open",
    sourceDomain: "nuclear-cooling",
    sourceAnchor: "valve-trip-spec",
    sourceText:
      "Defaulting safety valves to immediate lockdown when sensors disagree prevents catastrophic meltdowns while risking self-inflicted outages.",
    sourceQuote: "Immediate trip lockdown stopped breaches yet caused two false-alarm outages.",
    targetDomain: "vault-gatekeeper",
    targetQuery:
      "Halting badge entry to reject on error blocks intruders at the expense of operational downtime versus fail-open bypass.",
  },
  {
    id: "pair_10_fragmentation",
    predicate: "context_fragmentation_vs_cognitive_load",
    sourceDomain: "journalism-desk",
    sourceAnchor: "investigation-workflow",
    sourceText:
      "Scattering interview transcripts across twelve siloed notebooks overwhelms working memory and drops key leads.",
    sourceQuote: "Fragmented notes taxed mental overhead until we lost track of sources.",
    targetDomain: "household-errands",
    targetQuery:
      "Splitting bills, groceries, and school reminders across too many channels and browser tabs exhausts attention and causes dropped commitments.",
  },
  {
    id: "pair_11_boundary_leakage",
    predicate: "boundary_leakage_vs_workflow_friction",
    sourceDomain: "biotech-cleanroom",
    sourceAnchor: "airlock-protocol",
    sourceText:
      "Skipping gowning airlock steps to eliminate tedious friction invites cross-boundary contamination into sterile vials.",
    sourceQuote: "Removing cleanroom friction invited bleed across sterile walls.",
    targetDomain: "client-advisory",
    targetQuery:
      "Bypassing cumbersome manual copy isolation between competing accounts for convenience risks spillover and isolation breaches.",
  },
  {
    id: "pair_12_verification_cost",
    predicate: "verification_cost_vs_error_severity",
    sourceDomain: "bridge-inspection",
    sourceAnchor: "cable-review-log",
    sourceText:
      "Skipping expensive ultrasonic cable inspections to cut testing effort backfires when catastrophic failure severity is unbounded.",
    sourceQuote: "Saving inspection time left a fatal flaw with irreparable harm.",
    targetDomain: "payroll-disbursement",
    targetQuery:
      "Cutting audit overhead by waiving pre-wire validation burden risks costly mistakes with massive blast radius.",
  },
];

/**
 * 12 adversarial hard-negative distractors: mention domain-rich nouns and even surface terms
 * WITHOUT expressing a genuine structural tension/tradeoff -> MUST stay strictly silent!
 */
export const ADVERSARIAL_HARD_NEGATIVES: readonly HardNegativeDistractor[] = [
  {
    id: "neg_01",
    domain: "weather",
    query: "Light rain is forecast for Thursday afternoon across coastal neighborhoods.",
    trapReason: "Pure factual weather report",
  },
  {
    id: "neg_02",
    domain: "surface_speed_only",
    query: "We shipped the updated PDF typography guide and archived the previous draft folder.",
    trapReason: "Mentions shipping & archiving with zero tension",
  },
  {
    id: "neg_03",
    domain: "surface_privacy_only",
    query: "The privacy notice link was moved to the footer and translated into Japanese.",
    trapReason: "Mentions privacy keyword without utility tradeoff",
  },
  {
    id: "neg_04",
    domain: "surface_metric_only",
    query: "Quarterly revenue metrics and exam attendance sheets were uploaded to the shared drive.",
    trapReason: "Mentions metrics + exam with zero gaming/objective conflict",
  },
  {
    id: "neg_05",
    domain: "surface_two_nouns",
    query: "We reviewed both the local bakery invoice and the global travel itinerary before lunch.",
    trapReason: "Contains 'local' and 'global' casually with zero optimization tradeoff",
  },
  {
    id: "neg_06",
    domain: "surface_cache_only",
    query: "The browser refreshed the icon stylesheet after we updated the favicon PNG.",
    trapReason: "Routine refresh without silent drift or stale execution",
  },
  {
    id: "neg_07",
    domain: "surface_tabs_only",
    query: "I bookmarked three recipe tabs and printed the weekend grocery list for Saturday.",
    trapReason: "Mentions tabs/lists without fragmentation overload",
  },
  {
    id: "neg_08",
    domain: "surface_debt_only",
    query: "The library returned the overdue hardcover novel and printed a zero-balance receipt.",
    trapReason: "Neutral administrative closure",
  },
  {
    id: "neg_09",
    domain: "surface_verification_only",
    query: "The receptionist verified the visitor pass and pointed him toward Conference Room B.",
    trapReason: "Mentions verification with zero cost-vs-severity tension",
  },
  {
    id: "neg_10",
    domain: "surface_approval_only",
    query: "Alice approved the catering menu featuring roasted vegetables and sparkling water.",
    trapReason: "Mentions approval without autonomy-vs-oversight tension",
  },
  {
    id: "neg_11",
    domain: "surface_bottleneck_free",
    query: "The morning shuttle arrived on schedule and dropped passengers at Terminal 2.",
    trapReason: "Smooth transport narration, zero congestion shift",
  },
  {
    id: "neg_12",
    domain: "surface_zh_routine",
    query: "今天下午三点和产品团队同步了新版原型配色方案，并整理好了会议纪要。",
    trapReason: "Routine Chinese status update with zero tradeoff",
  },
];

/**
 * Group 3 corpus: 10 bilingual hard constraints & negations tested across
 * 3-act window clear + Model A -> Model B swap + partial counter-evidence overturn.
 */
export interface EvalHardConstraint {
  id: string;
  section: "goalAndJudgment" | "verifiedFacts" | "rejectedOptions" | "blockersAndNextStep";
  text: string;
  evidenceQuote: string;
  requiredTokens: readonly string[];
  /** If true, this assumption is targeted for intentional partial overturn in Act 3. */
  overturnedInAct3?: boolean;
}

export const ACT_THREE_HARD_CONSTRAINTS: readonly EvalHardConstraint[] = [
  {
    id: "hc_01",
    section: "goalAndJudgment",
    text: "Never bypass Ring-0 2PC when writing to mounted plain folders.",
    evidenceQuote: "Constitutional rule: all folder mutations go through Ring-0 2PC.",
    requiredTokens: ["never", "ring-0", "2pc"],
  },
  {
    id: "hc_02",
    section: "goalAndJudgment",
    text: "严禁在未完成 WAL 截断与 VACUUM 前宣称碎钥遗忘完成。",
    evidenceQuote: "硬约束：必须严格校验 WAL TRUNCATE 与 VACUUM 后 0 明文字节。",
    requiredTokens: ["严禁", "wal", "vacuum"],
  },
  {
    id: "hc_03",
    section: "goalAndJudgment",
    text: "Must not overwrite external human file edits during undo; always emit conflict draft.",
    evidenceQuote: "User manual edits take strict priority over automated undo.",
    requiredTokens: ["must not", "conflict"],
  },
  {
    id: "hc_04",
    section: "verifiedFacts",
    text: "Zero plaintext secret values may ever enter SQLite tables, WAL, or HTTP stdout.",
    evidenceQuote: "CredentialVault stores only metadata in SQLite and values in 0600 files.",
    requiredTokens: ["zero", "sqlite"],
  },
  {
    id: "hc_05",
    section: "verifiedFacts",
    text: "绝不能在静态系统前缀中写入分钟级或秒级动态时间戳，防止缓存击穿。",
    evidenceQuote: "静态前缀缓存安全规则：禁止分钟时间戳。",
    requiredTokens: ["绝不能", "时间戳"],
  },
  {
    id: "hc_06",
    section: "verifiedFacts",
    text: "Lightweight turns must stay strictly below 1500 estimated tool schema tokens.",
    evidenceQuote: "Two-tier lazy tool mounting keeps lightweight turns fast.",
    requiredTokens: ["must", "1500"],
  },
  {
    id: "hc_07",
    section: "rejectedOptions",
    text: "Rejected external hosted vector DB because it cannot guarantee local atomic crypto-shredding.",
    evidenceQuote: "Deliberation dlb_storage: FTS5 + 30 structural predicates chosen instead.",
    requiredTokens: ["cannot", "crypto-shredding"],
  },
  {
    id: "hc_08",
    section: "rejectedOptions",
    text: "禁止在非代码空间暴露 Git 分支或终端研发面板，保持个人空间冷静。",
    evidenceQuote: "Anti-Feature #4: 研发工作台仅挂代码仓时按需可见。",
    requiredTokens: ["禁止", "非代码空间"],
  },
  {
    id: "hc_09",
    section: "blockersAndNextStep",
    text: "Do not trust client-supplied humanStated or explicitHumanOverride booleans in HTTP bodies.",
    evidenceQuote: "Wave 2 security audit: authority flags must be derived server-side from DaemonAuthContext.",
    requiredTokens: ["do not", "humanstated"],
  },
  {
    id: "hc_10",
    section: "blockersAndNextStep",
    text: "Current tentative deployment schedule assumes EU relay latency stays below 120ms.",
    evidenceQuote: "Initial staging probe reported 88ms p95; flip if latency exceeds 150ms.",
    requiredTokens: ["120ms", "eu"],
    overturnedInAct3: true,
  },
];
