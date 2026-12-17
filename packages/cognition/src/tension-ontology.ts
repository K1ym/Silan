import type { TensionPredicate } from "../../contracts/src/index.ts";
import { TENSION_PREDICATES } from "../../contracts/src/index.ts";

export type StructuralDimension =
  | "temporal"
  | "safety"
  | "measurement"
  | "modularity"
  | "governance"
  | "information"
  | "resources"
  | "coordination";

export interface PredicateSpec {
  predicate: TensionPredicate;
  poleA: readonly string[];
  poleB: readonly string[];
  mechanism: readonly string[];
  canonicalSkeleton: string;
  neighbors: ReadonlyArray<readonly [TensionPredicate, number]>;
  dimensions: readonly StructuralDimension[];
}

export const PREDICATE_ONTOLOGY: Readonly<Record<TensionPredicate, PredicateSpec>> = {
  local_opt_vs_global_opt: {
    predicate: "local_opt_vs_global_opt",
    poleA: ["local opt", "isolated subsystem", "subunit", "silo", "department target", "single team", "each node", "局部最优", "单个模块", "各自优化"],
    poleB: ["global opt", "system-wide", "end-to-end", "overall performance", "whole system", "total throughput", "全局", "整体性能", "端到端", "系统级"],
    mechanism: ["suboptimal", "harm the whole", "worse overall", "greedily", "myopic", "整体变差", "反而拖慢", "全局下降"],
    canonicalSkeleton: "Optimizing an isolated subsystem in isolation degrades end-to-end system performance.",
    neighbors: [["bottleneck_shift_after_optimization", 0.76], ["incentive_misalignment_across_actors", 0.72]],
    dimensions: ["modularity", "resources"],
  },
  speed_vs_reversibility: {
    predicate: "speed_vs_reversibility",
    poleA: ["accelerating", "rushing", "rush", "expedite", "moving faster", "haste", "ship early", "move too fast", "加速", "赶进度", "仓促", "抢先", "太快"],
    poleB: ["reversib", "irreversib", "undo", "rollback", "one-way", "permanent commitment", "locked in", "cannot take back", "unwind", "可逆", "不可逆", "回滚", "撤销", "覆水难收"],
    mechanism: ["one-way door", "lock-in", "hard to undo", "point of no return", "单行道", "无法挽回"],
    canonicalSkeleton: "Moving faster into an irreversible commitment destroys the ability to unwind mistakes cheaply.",
    neighbors: [["irreversible_threshold_under_uncertainty", 0.78], ["strict_gate_vs_iteration_velocity", 0.72]],
    dimensions: ["temporal", "safety"],
  },
  precision_vs_recall: {
    predicate: "precision_vs_recall",
    poleA: ["precision", "false positive", "false alarm", "spurious alert", "alert fatigue", "wrongly flag", "alarm strictness", "tightening", "精确", "误报", "噪音", "假阳性"],
    poleB: ["recall", "false negative", "missed", "missing valid", "slip past", "overlook", "catch every", "genuine threat", "dangerous item", "召回", "漏报", "遗漏", "假阴性"],
    mechanism: ["tightening filter", "looser threshold", "miss real cases", "drown in alerts", "提高门槛", "漏掉真"],
    canonicalSkeleton: "Tightening selection thresholds cuts false alarms at the direct cost of missing valid positives.",
    neighbors: [["fail_closed_vs_fail_open", 0.72], ["verification_cost_vs_error_severity", 0.7]],
    dimensions: ["measurement", "safety"],
  },
  exploration_vs_exploitation: {
    predicate: "exploration_vs_exploitation",
    poleA: ["explor", "experiment", "search new", "try untested", "discover", "novel option", "探索", "试错", "尝新", "实验"],
    poleB: ["exploit", "harvest", "known winner", "proven winner", "cash cow", "double down", "existing routine", "利用", "收割", "复用", "深挖现有"],
    mechanism: ["bandit", "local peak", "starves discovery", "never converge", "停留在旧解", "不收敛"],
    canonicalSkeleton: "Over-allocating capacity to known winners starves discovery of superior alternatives.",
    neighbors: [["novelty_vs_proven_reliability", 0.74], ["breadth_vs_depth", 0.72]],
    dimensions: ["resources", "temporal"],
  },
  autonomy_vs_oversight: {
    predicate: "autonomy_vs_oversight",
    poleA: ["autonom", "self-direct", "delegat", "execution freedom", "without asking", "unsupervised", "empower", "自主", "放权", "独立决定", "自治"],
    poleB: ["oversight", "approv", "supervis", "sign-off", "human review", "accountability", "micromanag", "审批", "监督", "把关", "人工确认", "管太死"],
    mechanism: ["rubber stamp", "rogue action", "approval bottleneck", "失控", "审批拥堵"],
    canonicalSkeleton: "Granting execution freedom speeds action but weakens accountability unless oversight scales selectively.",
    neighbors: [["centralized_vs_distributed_authority", 0.75], ["strict_gate_vs_iteration_velocity", 0.7]],
    dimensions: ["governance", "coordination"],
  },
  privacy_vs_utility: {
    predicate: "privacy_vs_utility",
    poleA: ["privac", "confidential", "anonymiz", "personal trace", "personal data", "patient diar", "redact", "secret", "expose", "敏感", "隐私", "保密", "脱敏", "泄露"],
    poleB: ["utilit", "personaliz", "convenien", "accurate recommendation", "analytics", "service relevance", "diagnostic", "效用", "便利", "精准推荐", "可用性"],
    mechanism: ["data collection", "surveillance", "blind without data", "confidentiality exposure", "数据采集", "看不清"],
    canonicalSkeleton: "Collecting finer personal context improves service relevance while expanding confidentiality exposure.",
    neighbors: [["boundary_leakage_vs_workflow_friction", 0.75], ["fail_closed_vs_fail_open", 0.68]],
    dimensions: ["safety", "information"],
  },
  coupling_vs_cohesion: {
    predicate: "coupling_vs_cohesion",
    poleA: ["coupl", "entangl", "tightly linked", "shared state", "ripple effect", "interdepend", "internal mechanic", "耦合", "牵一发", "紧绑定", "强依赖"],
    poleB: ["cohesi", "modular", "decoupl", "self-contained", "isolated unit", "clean boundary", "cascading breakage", "内聚", "解耦", "模块边界", "独立组件"],
    mechanism: ["changing one breaks", "glue code", "spaghetti", "cascading breakage", "改一处坏一片", "胶水代码"],
    canonicalSkeleton: "Sharing internal mechanics across modules saves short-term plumbing while causing cascading breakage.",
    neighbors: [["abstraction_vs_transparency", 0.72], ["boundary_leakage_vs_workflow_friction", 0.7]],
    dimensions: ["modularity"],
  },
  abstraction_vs_transparency: {
    predicate: "abstraction_vs_transparency",
    poleA: ["abstraction", "black box", "wrapper", "hide complexity", "hide detail", "hiding complexity", "encapsulat", "抽象", "黑盒", "封装", "隐藏细节"],
    poleB: ["transparen", "inspectab", "diagnos", "root cause", "visible", "under the hood", "traceab", "透明", "可见", "可调试", "底层原理"],
    mechanism: ["leaky abstraction", "cannot diagnose", "opaque failure", "obscures root cause", "黑箱故障", "排障困难"],
    canonicalSkeleton: "Hiding complexity behind clean layers simplifies routine use but obscures root causes when failures strike.",
    neighbors: [["coupling_vs_cohesion", 0.72], ["hidden_assumption_vs_observable_fact", 0.7]],
    dimensions: ["modularity", "information"],
  },
  eager_vs_lazy_commitment: {
    predicate: "eager_vs_lazy_commitment",
    poleA: ["eager", "upfront", "pre-commit", "early binding", "lock in early", "committing resources early", "speculativ", "提前锁定", "过早承诺", "预先分配"],
    poleB: ["lazy", "defer", "just-in-time", "on demand", "postpone", "late binding", "last-minute scramble", "延迟决策", "按需", "推迟绑定"],
    mechanism: ["wasted prep", "wastes investment", "missed window", "premature", "过早投入", "临时来不及"],
    canonicalSkeleton: "Committing resources early avoids last-minute scrambles yet wastes investment when conditions shift.",
    neighbors: [["sunk_cost_vs_option_value", 0.74], ["irreversible_threshold_under_uncertainty", 0.72]],
    dimensions: ["temporal", "resources"],
  },
  centralized_vs_distributed_authority: {
    predicate: "centralized_vs_distributed_authority",
    poleA: ["centraliz", "single authority", "headquarters", "top-down", "unified control", "concentrating decision", "集中", "统一管控", "自上而下", "中心化"],
    poleB: ["distribut", "decentraliz", "federat", "local decision", "at the edges", "autonomous branch", "分布式", "去中心化", "下放", "联邦"],
    mechanism: ["single point of bottleneck", "divergent standards", "blind spots at the edges", "各自为政", "总部瓶颈"],
    canonicalSkeleton: "Concentrating decision power enforces coherence while creating bottlenecks and blind spots at the edges.",
    neighbors: [["autonomy_vs_oversight", 0.75], ["consistency_vs_availability", 0.72]],
    dimensions: ["governance", "coordination"],
  },
  short_term_relief_vs_long_term_debt: {
    predicate: "short_term_relief_vs_long_term_debt",
    poleA: ["short-term", "quick fix", "band-aid", "hasty plaster", "workaround", "temporary relief", "shortcut", "painkiller", "payday loan", "应急", "临时补丁", "止痛", "权宜之计", "短期"],
    poleB: ["long-term", "debt", "compound", "structural damage", "maintenance burden", "future cost", "chronic", "长期", "欠债", "技术债", "后患", "复利代价"],
    mechanism: ["kick the can", "pays interest", "harder later", "piled up", "饮鸩止渴", "越滚越大"],
    canonicalSkeleton: "Taking an expedient shortcut eases immediate pain while compounding structural maintenance debt.",
    neighbors: [["sunk_cost_vs_option_value", 0.7], ["speed_vs_reversibility", 0.68]],
    dimensions: ["temporal", "resources"],
  },
  consistency_vs_availability: {
    predicate: "consistency_vs_availability",
    poleA: ["consisten", "strict truth", "strict order", "linearizab", "up-to-date", "exact agreement", "synchronized", "强一致", "严格同步", "账目一致"],
    poleB: ["availab", "uptime", "uninterrupted service", "keep serving", "offline", "respond immediately", "partition", "高可用", "不中断", "断网可用", "立即响应"],
    mechanism: ["network split", "stale read", "refuse service", "during disconnection", "分区断联", "读到脏数据", "拒绝服务"],
    canonicalSkeleton: "Refusing stale operations during disconnection preserves strict truth at the cost of uninterrupted service.",
    neighbors: [["fail_closed_vs_fail_open", 0.74], ["centralized_vs_distributed_authority", 0.72]],
    dimensions: ["safety", "coordination"],
  },
  generality_vs_specificity: {
    predicate: "generality_vs_specificity",
    poleA: ["generaliz", "generic", "universal", "one-size-fits-all", "hypothetical case", "broad framework", "通用", "大而全", "普适", "平台化"],
    poleB: ["specific", "tailor", "bespoke", "custom", "specialized", "concrete problem", "domain-fit", "专用", "定制", "特化", "针对性"],
    mechanism: ["fits nobody well", "over-engineered", "bloats design", "削足适履", "过度设计"],
    canonicalSkeleton: "Generalizing a solution for every hypothetical case bloats design and dulls fit for the concrete problem.",
    neighbors: [["abstraction_vs_transparency", 0.7], ["breadth_vs_depth", 0.68]],
    dimensions: ["modularity"],
  },
  novelty_vs_proven_reliability: {
    predicate: "novelty_vs_proven_reliability",
    poleA: ["novel", "bleeding edge", "unproven innovation", "cutting-edge", "untested", "shiny tech", "新技术", "尝鲜", "前沿", "未验证"],
    poleB: ["proven", "battle-tested", "mature", "dependable", "track record", "known reliability", "成熟", "久经考验", "稳健", "可靠"],
    mechanism: ["unknown failure mode", "unknown edge case", "stagnation", "踩坑", "未知缺陷"],
    canonicalSkeleton: "Adopting unproven innovations sacrifices proven reliability while introducing unknown failure modes.",
    neighbors: [["exploration_vs_exploitation", 0.74], ["verification_cost_vs_error_severity", 0.68]],
    dimensions: ["safety", "temporal"],
  },
  breadth_vs_depth: {
    predicate: "breadth_vs_depth",
    poleA: ["breadth", "many fronts", "many topics", "spread thin", "spreading attention", "shallow", "multi-front", "广度", "铺太开", "全面覆盖", "浅尝辄止"],
    poleB: ["depth", "deep mastery", "focus", "thorough", "single problem", "drill down", "深度", "深耕", "专注", "吃透"],
    mechanism: ["stretched thin", "tunnel vision", "prevents deep mastery", "精力分散", "顾此失彼"],
    canonicalSkeleton: "Spreading attention across many fronts improves coverage while preventing deep mastery of critical bottlenecks.",
    neighbors: [["context_fragmentation_vs_cognitive_load", 0.74], ["exploration_vs_exploitation", 0.72]],
    dimensions: ["resources", "information"],
  },
  push_vs_pull_coordination: {
    predicate: "push_vs_pull_coordination",
    poleA: ["pushing update", "push notification", "broadcast", "interrupt", "notify everyone", "proactive alert", "spam", "主动推送", "群发", "打断", "强提醒"],
    poleB: ["pull on demand", "on-demand", "fetch when ready", "subscribe", "check when ready", "polling", "按需拉取", "自取", "订阅", "主动查询"],
    mechanism: ["notification fatigue", "constant recipient interruption", "missed urgent update", "信息轰炸", "漏看紧急"],
    canonicalSkeleton: "Pushing updates proactively ensures urgency visibility at the expense of constant recipient interruption.",
    neighbors: [["context_fragmentation_vs_cognitive_load", 0.72], ["precision_vs_recall", 0.68]],
    dimensions: ["coordination", "information"],
  },
  fail_closed_vs_fail_open: {
    predicate: "fail_closed_vs_fail_open",
    poleA: ["fail-closed", "fail closed", "deny by default", "halting", "lockdown", "block all", "reject on error", "safety valve", "故障关闭", "默认拒绝", "熔断停机", "宁可拦死"],
    poleB: ["fail-open", "fail open", "allow through", "degrade gracefully", "keep running", "bypass check", "self-inflicted outage", "故障放行", "降级通过", "继续放行"],
    mechanism: ["outage on false alarm", "breach on failure", "catastrophic leak", "when sensors disagree", "误拦瘫痪", "漏放事故"],
    canonicalSkeleton: "Halting on uncertainty prevents catastrophic breaches while risking self-inflicted outages when checks falter.",
    neighbors: [["verification_cost_vs_error_severity", 0.74], ["consistency_vs_availability", 0.74]],
    dimensions: ["safety"],
  },
  strict_gate_vs_iteration_velocity: {
    predicate: "strict_gate_vs_iteration_velocity",
    poleA: ["strict gate", "pre-release gate", "heavy review", "approval gate", "compliance check", "sign-off", "audit gate", "严审", "强门禁", "卡口", "准入检查"],
    poleB: ["velocity", "iteration", "cadence", "ship rapidly", "feedback loop", "tempo", "agile", "迭代速度", "交付节奏", "敏捷", "快速试错"],
    mechanism: ["queue piles up", "defects slip through", "slowing feedback", "卡死节奏", "放水出事故"],
    canonicalSkeleton: "Adding pre-release gates catches defects early while slowing feedback loops and queuing work.",
    neighbors: [["speed_vs_reversibility", 0.72], ["verification_cost_vs_error_severity", 0.74]],
    dimensions: ["governance", "temporal"],
  },
  explicit_contract_vs_tacit_adaptation: {
    predicate: "explicit_contract_vs_tacit_adaptation",
    poleA: ["explicit contract", "codifying", "written spec", "formal protocol", "strict schema", "rigid rule", "明文契约", "正式规范", "写死协议", "白纸黑字"],
    poleB: ["tacit", "informal", "improvis", "unspoken", "fluid adaptation", "flexible convention", "默契", "口头约定", "随机应变", "灵活调整"],
    mechanism: ["drift in understanding", "bureaucratic friction", "limits fluid adaptation", "理解偏差", "僵化"],
    canonicalSkeleton: "Codifying every expectation eliminates ambiguity yet limits fluid adaptation when context shifts.",
    neighbors: [["silent_drift_vs_explicit_invalidation", 0.72], ["boundary_leakage_vs_workflow_friction", 0.7]],
    dimensions: ["governance", "coordination"],
  },
  single_source_vs_redundant_resilience: {
    predicate: "single_source_vs_redundant_resilience",
    poleA: ["single source", "single canonical", "sole supplier", "single copy", "authoritative source", "no duplicate", "单一来源", "唯一真源", "单点", "独家供应"],
    poleB: ["redundan", "replica", "fallback", "multi-vendor", "resilien", "single-point fragility", "冗余", "灾备", "双活", "多供应商", "备份"],
    mechanism: ["single point of failure", "sync divergence", "sync conflict", "单点故障", "副本不一致"],
    canonicalSkeleton: "Maintaining a single canonical source eliminates sync conflicts while creating single-point fragility.",
    neighbors: [["consistency_vs_availability", 0.7], ["silent_drift_vs_explicit_invalidation", 0.68]],
    dimensions: ["safety", "modularity"],
  },
  sunk_cost_vs_option_value: {
    predicate: "sunk_cost_vs_option_value",
    poleA: ["sunk cost", "already invested", "past unrecoverable", "prior outlay", "spent months", "year of building", "all that effort", "so much effort", "wasting", "沉没成本", "已经投入", "前功尽弃", "舍不得放弃"],
    poleB: ["option value", "pivot", "walk away", "cut losses", "cutting losses", "quitting", "abandon", "keep going", "forfeit", "选择权", "止损", "转向", "及时抽身"],
    mechanism: ["throwing good money after bad", "escalating commitment", "traps actors", "traps teams", "sinking boat", "越陷越深", "继续砸钱"],
    canonicalSkeleton: "Clinging to past unrecoverable investment traps actors in failing paths and forfeits superior pivots.",
    neighbors: [["eager_vs_lazy_commitment", 0.74], ["short_term_relief_vs_long_term_debt", 0.7]],
    dimensions: ["temporal", "resources"],
  },
  proxy_metric_vs_true_objective: {
    predicate: "proxy_metric_vs_true_objective",
    poleA: ["proxy", "surrogate indicator", "kpi", "leaderboard", "exam score", "test score", "for the test", "memoriz", "cramm", "vanity number", "quota", "指标", "分数", "考核", "刷量", "应试", "代理指标"],
    poleB: ["true objective", "actual goal", "real outcome", "comprehension", "understanding the material", "actually understanding", "genuine mastery", "genuine quality", "customer value", "真实目标", "真正价值", "实际效果", "核心能力"],
    mechanism: ["goodhart", "game the", "gaming the", "optimize the number", "target becomes", "唯指标论", "刷分", "偏离初衷"],
    canonicalSkeleton: "Optimizing an easily measured surrogate indicator degrades the true objective once actors game the score.",
    neighbors: [["incentive_misalignment_across_actors", 0.76], ["local_opt_vs_global_opt", 0.7]],
    dimensions: ["measurement", "governance"],
  },
  hidden_assumption_vs_observable_fact: {
    predicate: "hidden_assumption_vs_observable_fact",
    poleA: ["assumption", "unexamined premise", "presum", "unverified belief", "took for granted", "implicit premise", "假设", "想当然", "未经验证", "隐含前提"],
    poleB: ["observable", "empirical", "measured", "evidence", "verified fact", "observable reality", "ground truth", "实测", "可观测", "事实证据", "真实数据"],
    mechanism: ["premise collapsed", "never tested", "diverges from belief", "前提失效", "打脸"],
    canonicalSkeleton: "Building plans on unexamined premises fails abruptly when observable reality diverges from belief.",
    neighbors: [["silent_drift_vs_explicit_invalidation", 0.74], ["abstraction_vs_transparency", 0.7]],
    dimensions: ["information", "measurement"],
  },
  bottleneck_shift_after_optimization: {
    predicate: "bottleneck_shift_after_optimization",
    poleA: ["optimiz", "sped up", "speed up", "doubled", "widening", "widened", "accelerat", "removed jam", "优化", "提速", "扩容", "打通"],
    poleB: ["bottleneck", "downstream", "next stage", "next unscaled stage", "congestion", "clogged", "can't keep up", "cannot keep up", "backed up", "relocates queue", "queue shifted", "new choke", "瓶颈转移", "下游堵死", "新瓶颈", "积压到下一环"],
    mechanism: ["theory of constraints", "braess", "moved the jam", "upstream floods downstream", "只是把堵点挪到", "下游扛不住"],
    canonicalSkeleton: "Accelerating a non-terminal stage merely relocates congestion downstream without lifting total throughput.",
    neighbors: [["local_opt_vs_global_opt", 0.76]],
    dimensions: ["resources", "modularity"],
  },
  incentive_misalignment_across_actors: {
    predicate: "incentive_misalignment_across_actors",
    poleA: ["incentive", "reward", "bonus", "commission", "self-interest", "divergent payoff", "department goal", "激励", "提成", "绩效", "利益"],
    poleB: ["misalign", "principal", "collective outcome", "counterparty", "externaliz", "错位", "博弈", "损害整体", "各自算盘", "委托代理"],
    mechanism: ["moral hazard", "principal-agent", "shift risk onto", "道德风险", "把风险转嫁"],
    canonicalSkeleton: "When actors are rewarded on divergent payoffs, rational individual behavior undermines collective outcomes.",
    neighbors: [["proxy_metric_vs_true_objective", 0.76], ["local_opt_vs_global_opt", 0.72]],
    dimensions: ["governance", "coordination"],
  },
  irreversible_threshold_under_uncertainty: {
    predicate: "irreversible_threshold_under_uncertainty",
    poleA: ["irreversib", "point of no return", "permanent threshold", "tipping point", "cannot undo", "non-recoverable", "不可逆", "临界点", "无法回头", "永久性"],
    poleB: ["uncertain", "incomplete information", "fog", "reversible doubt", "ambiguous", "before knowing", "noisy signal", "不确定", "信息不全", "迷雾", "尚不明朗"],
    mechanism: ["cross the line", "premature commit", "precipice", "lasting loss", "贸然越线", "在未知中下注"],
    canonicalSkeleton: "Crossing a permanent threshold before uncertainty resolves converts reversible doubt into lasting loss.",
    neighbors: [["speed_vs_reversibility", 0.78], ["eager_vs_lazy_commitment", 0.72]],
    dimensions: ["safety", "temporal"],
  },
  context_fragmentation_vs_cognitive_load: {
    predicate: "context_fragmentation_vs_cognitive_load",
    poleA: ["fragment", "scattered", "scattering", "split across", "splitting", "context switch", "browser tabs", "too many tabs", "many channels", "siloed notes", "碎片化", "分散在", "频繁切换", "到处都是"],
    poleB: ["cognitive load", "overwhelm", "working memory", "mental overhead", "lose track", "exhaust", "认知负荷", "注意力", "脑力过载", "记不住"],
    mechanism: ["switching tax", "drop threads", "dropped commitment", "lost context", "切换成本", "丢上下文"],
    canonicalSkeleton: "Splitting related state across too many channels taxes working memory and causes dropped commitments.",
    neighbors: [["breadth_vs_depth", 0.74], ["push_vs_pull_coordination", 0.72]],
    dimensions: ["information", "resources"],
  },
  silent_drift_vs_explicit_invalidation: {
    predicate: "silent_drift_vs_explicit_invalidation",
    poleA: ["silent drift", "stale", "outdated", "quietly diverged", "cached assumption", "cached belief", "rot", "unnoticed change", "静默漂移", "过期", "悄悄失效", "旧缓存"],
    poleB: ["invalidat", "revoke", "expire", "re-verify", "bust cache", "explicit flip", "fresh check", "obsolete", "显式失效", "作废", "重新核验", "强制刷新"],
    mechanism: ["acting on stale", "execute on obsolete", "led hikers astray", "zombie approval", "拿着旧前提", "僵尸审批"],
    canonicalSkeleton: "Allowing derived state to drift without explicit invalidation causes actors to execute on obsolete premises.",
    neighbors: [["hidden_assumption_vs_observable_fact", 0.74], ["explicit_contract_vs_tacit_adaptation", 0.72]],
    dimensions: ["information", "safety"],
  },
  boundary_leakage_vs_workflow_friction: {
    predicate: "boundary_leakage_vs_workflow_friction",
    poleA: ["leak", "cross-boundary", "contamination", "bleed across", "isolation breach", "spillover", "越界", "泄露", "串味", "边界击穿", "污染"],
    poleB: ["friction", "tedious", "extra step", "airlock", "manual copy", "cumbersome", "slow handoff", "摩擦", "繁琐", "额外步骤", "来回切"],
    mechanism: ["bypass isolation", "convenience breaks wall", "removing isolation friction", "图省事绕过隔离", "边界形同虚设"],
    canonicalSkeleton: "Removing isolation friction for convenience invites cross-boundary leakage into trusted contexts.",
    neighbors: [["privacy_vs_utility", 0.75], ["coupling_vs_cohesion", 0.7]],
    dimensions: ["safety", "governance"],
  },
  verification_cost_vs_error_severity: {
    predicate: "verification_cost_vs_error_severity",
    poleA: ["verification cost", "skipping verification", "expensive check", "testing effort", "audit overhead", "inspection time", "validation burden", "验证成本", "核查代价", "测试开销", "检查太贵"],
    poleB: ["severity", "catastrophic", "blast radius", "fatal flaw", "irreparable harm", "high stakes", "costly mistake", "严重后果", "灾难性", "代价极高", "出事扛不住"],
    mechanism: ["skip check", "unverified blast", "省小钱吃大亏", "跳过核验"],
    canonicalSkeleton: "Skipping verification to save effort backfires whenever error severity is not strictly bounded.",
    neighbors: [["fail_closed_vs_fail_open", 0.74], ["strict_gate_vs_iteration_velocity", 0.74]],
    dimensions: ["safety", "resources"],
  },
};

/**
 * Genuine structural tension / tradeoff / adverse-consequence markers.
 * Deliberately excludes neutral temporal/conjunctive words ("before", "while", "until", "and")
 * so plain descriptive sentences never trigger false analogies.
 */
const TENSION_CONSEQUENCE_EN_RX =
  /\b(?:instead\s+of|rather\s+than|at\s+the\s+(?:expense|price|cost)\s+of|in\s+exchange\s+for|trade-?off|versus|vs\.?|sacrific\w*|forfeit\w*|degrad\w*|erod\w*|undermin\w*|harm\w*|hurt\w*|backfir\w*|worsen\w*|clog\w*|chok\w*|overwhelm\w*|exhaust\w*|starv\w*|trap(?:s|ped|ping)?\b|lock(?:s|ed|ing)?\s+in|miss(?:es|ed|ing)?\b|slip(?:s|ped|ping)?\s+(?:past|through)|rot(?:s|ted|ting)?\b|stale|obsolete|astray|outage|leak\w*|expos\w*|breach\w*|risk\w*|cannot\b|can't\b|unable\s+to|keep\s+up|fall(?:s|ing)?\s+behind|pil(?:e|es|ed|ing)\s+up|bottleneck|wast(?:e|es|ed|ing)\b|stop(?:s|ped|ping)?\s+\w+ing|prevent(?:s|ed|ing)?\b|eliminat\w*|destroy\w*|compound\w*|burden|debt|one-way|irreversib\w*|fail-closed|fail-open|lockdown|gam(?:e|es|ing)\s+the|cramm\w*|memoriz\w*|relocat\w*|slow(?:s|ed|ing)\b|bloats?|dulls?|obscur\w*|weakens?|widening|without\s+(?:actually|verif|validat|invalidat|know|check|test|scan|re-?verif)|before\s+(?:verif|validat|know|scan|uncertain))\b/i;

const TENSION_CONSEQUENCE_ZH_RX =
  /(?:反而|牺牲|换取|权衡|导致|削弱|破坏|顾此失彼|偏离|堵死|失控|越.{1,8}越|代价|隐患|过早|无法|转嫁|吃大亏|积压|形同虚设|只顾|却不再|却导致|而不是|宁可)/;

function matchesCue(normalizedText: string, cue: string): boolean {
  const c = cue.toLowerCase();
  if (/[\u3400-\u9fff]/.test(c)) {
    return normalizedText.includes(c);
  }
  const escaped = c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[^a-z0-9])${escaped}`, "i").test(normalizedText);
}

export interface InferredPredicateScore {
  predicate: TensionPredicate;
  score: number;
  poleAHits: number;
  poleBHits: number;
  mechanismHits: number;
  hasTension: boolean;
}

/**
 * Infers structural tension predicates from natural-language text via dual-pole
 * PLUS mandatory tension/mechanism gating (0 LLM calls).
 * Ordinary sentences mentioning two surface words without an actual tradeoff or
 * adverse consequence stay strictly below the silence gate (<= 0.35).
 */
export function inferStructuralProfile(text: string): InferredPredicateScore[] {
  const normalized = text.toLowerCase().replace(/\s+/g, " ").trim();
  if (!normalized) return [];

  const hasTension = TENSION_CONSEQUENCE_EN_RX.test(normalized) || TENSION_CONSEQUENCE_ZH_RX.test(normalized);
  const scored: InferredPredicateScore[] = [];

  for (const predicate of TENSION_PREDICATES) {
    const spec = PREDICATE_ONTOLOGY[predicate];
    let poleAHits = 0;
    let poleBHits = 0;
    let mechanismHits = 0;

    for (const cue of spec.poleA) {
      if (matchesCue(normalized, cue)) poleAHits += 1;
    }
    for (const cue of spec.poleB) {
      if (matchesCue(normalized, cue)) poleBHits += 1;
    }
    for (const cue of spec.mechanism) {
      if (matchesCue(normalized, cue)) mechanismHits += 1;
    }

    let score = 0;
    if (poleAHits > 0 && poleBHits > 0) {
      if (hasTension || mechanismHits > 0) {
        score =
          0.8 +
          Math.min(0.12, (poleAHits + poleBHits - 2) * 0.04) +
          Math.min(0.08, mechanismHits * 0.05);
      } else {
        // Both poles appeared casually without any tradeoff/tension or mechanism -> SILENT!
        score = Math.min(0.35, 0.16 + 0.05 * (poleAHits + poleBHits));
      }
    } else if (mechanismHits >= 2 && (poleAHits > 0 || poleBHits > 0) && hasTension) {
      score = 0.8 + Math.min(0.12, (mechanismHits - 2) * 0.05);
    } else if (mechanismHits >= 1 && (poleAHits > 0 || poleBHits > 0) && hasTension) {
      score = 0.72 + Math.min(0.08, (poleAHits + poleBHits) * 0.03);
    } else if (poleAHits > 0 || poleBHits > 0 || mechanismHits > 0) {
      score = Math.min(0.28, 0.1 * (poleAHits + poleBHits + mechanismHits));
    }

    if (score > 0) {
      scored.push({
        predicate,
        score: Math.min(1, Math.max(0, score)),
        poleAHits,
        poleBHits,
        mechanismHits,
        hasTension,
      });
    }
  }

  return scored.sort((a, b) => b.score - a.score || a.predicate.localeCompare(b.predicate));
}

export function computeDimensionOverlap(a: TensionPredicate, b: TensionPredicate): number {
  if (a === b) return 1;
  const setA = new Set(PREDICATE_ONTOLOGY[a].dimensions);
  const setB = new Set(PREDICATE_ONTOLOGY[b].dimensions);
  let inter = 0;
  for (const dim of setA) {
    if (setB.has(dim)) inter += 1;
  }
  const union = setA.size + setB.size - inter;
  return union > 0 ? inter / union : 0;
}

export function getNeighborWeight(source: TensionPredicate, target: TensionPredicate): number {
  if (source === target) return 1;
  const spec = PREDICATE_ONTOLOGY[source];
  for (const [neighbor, weight] of spec.neighbors) {
    if (neighbor === target) return weight;
  }
  return 0;
}
