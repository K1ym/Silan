# Silan Microkernel Specification (v0.1)

## Ring-0: Five Orthogonal Mechanisms (Zero Business Vocabulary)

1. **`V` — Versioned Evidence DAG & Crypto-Shredding**
   - Append-only hash chain `C_i = SHA256(prev || header || SHA256(salt_i || plain_i))`.
   - AES-256-GCM envelope encryption per `dek_id` (`salt_i || plain_i` sealed together); `key_wraps` keyed by `(dek_id, kek_id)` so derived shadow artifacts sharing `dek_id` shred atomically with their source.
   - Three orthogonal dependency edges: `causal`, `support` (DNF `and_group`), and `authority`.
   - Linearized DEK-group preservation/shred state machine: `Active -> HeldRestricted -> ShredPending -> ShredCommitted -> Shredded`.
   - Purge sequence on `Shred`: synchronous hot-bypass bitmap invalidation -> delete all `key_wraps` for `dek_id` -> tombstone -> FTS5 delete + `optimize` -> `wal_checkpoint(TRUNCATE)` -> `VACUUM`.
   - Ternary rebuild closure: `Justified = lfp(SupportRules)` (rejects ungrounded cycles), `Clean = (ActualCausalClosure ∩ Forbidden == ∅)`, `Authorized = CurrentPolicyAllows`.
   - Tombstone dominance on peer sync prevents offline resurrection.

2. **`A` — Principal, Compartment, CapToken & IFC**
   - Capability attenuation intersects complete `ActionDescriptor` tuples `(right, target, purpose, worldScope)` atomically.
   - Dual-clock defense: continuous boot clock (`CLOCK_BOOTTIME` / `mach_continuous_time`) for execution & KEK TTLs + persisted `max_observed_wall_ts` high-water mark ratchet. Rollback triggers `ClockRollbackTrap` and zeroes all RAM-only KEK buffers (`0x00`).
   - Sovereign gate: authority epoch / policy mutation requires deterministic `HumanPort`. Emergency `{Hold, Shred, Revoke}` consumes `0` `attention`.

3. **`R` — Conserved Multi-Dimensional Reservation**
   - Dimensions: `money`, `compute`, `attention`, `disk`, `disclosure`.
   - Per-prefix invariants across all committed prefixes:
     - `Spent[k] + sum_{e in Live} Reserved[k](e) <= Limit[k]`
     - `Reserved[k](e) >= OutstandingExposure[k](e)`
   - Source-bound disclosure meter prevents Sybil DID and cross-program XOR coalition leaks.
   - Monotonic `fencing_token` for internal exclusive sinks.

4. **`E` — Mediated Effect Gate & 2PC**
   - States: `Proposed -> Prepared -> Authorized -> Dispatched -> Confirmed | OutcomeUnknown -> Reconciled`.
   - Durable obligations, reservations, and partial-unique `mutex_tuple` bind directly to `effect_id` at `Prepared` (independent of Ring-1 fiber lifetime).
   - Port-derived effect ceiling: `effectiveClass = max(declaredClass, port.physicalCeiling)`; untrusted adapters cannot self-declare `pure_read` or fake `compensatable` over mutating/egress ports.
   - Auto-escalation to `irreversible` when file prestate exceeds `prestateBudgetBytes`.
   - POSIX 2PC: independent `Prepared` tx recording `pre_hash`, `post_hash`, `fs_uuid` -> same-dir temp + `fsync(tmp)` -> CAS check (mismatch writes `.silan-conflict-*`, never overwrites!) -> `rename` -> `fsync(parent_dir)` (`EIO` yields `OutcomeUnknown`, never `Confirmed`).
   - Non-idempotent external sinks: atomic `request_out` / `response_in` markers; `balance_only` probes hard-lock `retry_count = 0` (`OutcomeUnknown`) to prevent ABA double-charges; `monotonic_cursor` verifies witness `(sinkId, amount)`.
   - `ENOSPC` ballast (`ballast.bin`): truncated solely for emergency `OutcomeUnknown / Shred` ledger persistence while locking normal `R_disk = 0`.

5. **`P` — Uniform Transducer Port & Dual-Ring Mailbox**
   - LLMs, small decision models, CLIs, deterministic referees, FS/net ports, sensors, and `HumanPort` all register as `TransducerPort` distinguished only by determinism, trust, egress flag, and allowed provenance tiers.
   - Preemptive Control Ring (`Shred / Revoke / Hold`) isolated from bounded Telemetry Ring (`TelemetryCoalescer` edge+window folding).
   - Synchronous `<30ms` `HotBypassIndex` invalidated via shared atomic epoch + lineage set before `Shred()` resolves.

## Ring-1: Closed `7+1` Orchestration Calculus & `ShadowTap`

- Combinators: `pure`, `invoke`, `seq`, `branch` (propagates `pcTaint`), `parReduce` (sibling cancel only aborts pre-dispatch work), `awaitWake` (CAS `(fiber_id, generation)` + manifest/authority/key revalidation), `loopBounded` (inherits root fuel), `handleTighten` (monotonic full-descriptor intersection).
- `runShadowTap`: detached from `parReduce` barrier, strips `{Export, Propose, Commit}`, blocks remote egress on `L_secret`, encrypts local derived logs under the source record's `dek_id`.

## Four Formal Closing Axioms

1. **A/R Joint-Observation Closure**: Low-privilege views use independent projected cursors; disclosure budgets bind to protected sources.
2. **R/E Unsettled-Risk Closure**: Obligations, risk reservations, and mutexes outlive fibers until verifiable settlement.
3. **A/E Linearization-Point Closure**: Authority epoch, TTLs, and fencing are verified at real execution boundaries.
4. **A/V Recovery & Lineage Closure**: Shred checks all controlled recovery paths; clean rebuild checks `lfp` grounding and actual causal read closure.
