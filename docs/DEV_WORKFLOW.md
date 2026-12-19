# Silan Development Workflow

> Operational collaboration & release cadence. Evolves with project phases without modifying the timeless root `AGENTS.md`. Only Lev amends governance authority (with date).

## 1. Roles
- **Lev (Decision Owner)**: Sets direction, approves irreversible decisions (kernel changes, breaking contracts, destructive ops, milestone tags/releases), performs real dogfooding sign-off, and holds sole authority over constitutional amendments.
- **Control Thread (Fresh Per Minor Milestone)**: Breaks down briefs, isolates parallel work, enforces ring boundaries, reviews & integrates changes. Never silently switches models.
- **Execution Agents (Isolated Branch / Worktree)**: Execute scoped briefs only. Never mutate Ring-0 contracts in parallel across concurrent branches; never sneak out-of-scope ideas into an active branch.
- **Independent Reviewer / Red-Team**: Never self-certify high-risk changes; triggered by change tier below.

## 2. Five-Step Task Loop
1. **3-Line Brief**: Every task brief states:
   - Single concrete goal
   - Explicit Non-Goals (>= 2)
   - Exact green command + real end-to-end verification path
2. **Contract, Plan & Prototype First**:
   - Backend/cross-layer work updates TypeScript schemas (`packages/contracts`) or SQLite migrations before implementation.
   - **Plan-Stage Anti-Hand-Rolling Gate (Approved by Lev, 2026-12-19)**: Every milestone, new subsystem, or `apps/web` plan MUST include a **Build vs. Adopt** table mapping each non-trivial technical concern (parsing, protocols/auth, network guards, client state/cache, event streams, UI primitives) to either a verified permissive-licensed library in `docs/architecture/TECH_STACK.md` or an explicit exemption (Ring-0/1 zero-dep invariant, or Silan-specific glue `<= 100 LOC`). Before implementation begins, run a **fresh-context independent Plan Review** (`delegate_task`, bounded to 1–2 passes) specifically checking whether the plan's spec, constraints, or acceptance cases nudge execution agents into hand-rolling commodities.
   - **Plan-Stage Universal-Human Gate (Approved by Lev, 2026-12-19)**: Every new capability, contract, schema, or UI plan MUST be checked against at least two non-developer personas (e.g., writer/learner, local shop owner/marketer, designer/illustrator, parent/home organizer, PM) alongside developers—keeping OS primitives domain-neutral, using open validated identifiers over closed tool/profession enums, and surfacing specialized tools on demand rather than forcing developer workflows onto universal views.
   - **Frontend Prototype-First Rule (Approved by Lev, 2026-12-17)**: Do NOT write React UI code in `apps/web/` until high-fidelity interactive HTML prototypes (desktop `1280px` + mobile `390px`, light & dark, realistic high-density content) are reviewed and explicitly approved by Lev.
3. **Isolated Execution**: Run in an isolated branch/worktree; record newly discovered ideas in `docs/architecture/ROADMAP.md` Parking Lot.
4. **Tiered Verification Gates (Mandatory Red-Team Acceptance Rule — Approved by Lev, 2026-12-17)**:
   - **Universal Version Acceptance Gate**: **Every version/milestone's feature delivery MUST pass an independent cross-model Red-Team subagent (`delegate_task`) review (`APPROVE`, 0 blocking) before acceptance, merge to `main`, or tagging.** No self-certification.
   - **Code-Stage Anti-Hand-Rolling Audit (Approved by Lev, 2026-12-19)**: Every Red-Team review MUST flag any newly introduced `> 100 LOC` hand-rolled commodity infrastructure outside Ring-0/1 (parsers, crypto/JWT, CIDR/SSRF, CLI arg parsing, UI primitives, fetch/cache/reconnect loops) lacking an approved Plan exemption as a **blocking** finding.
   - **Code & UI Anti-Dev-Chauvinism Audit (Approved by Lev, 2026-12-19)**: Red-Team reviews MUST flag as **blocking** any new closed enum, core schema, or universal UI surface that hardcodes developer-only shell commands, single-profession rigid workflows, temporary tool brands, or raw engineering jargon when a domain-neutral primitive or on-demand recipe suffices.
   - **L1 (Ring-1.5 Cognition / Ring-2 Ports / UI changes)**: Layer unit tests + `npm run test:boundary` + real end-to-end verification pass + **independent cross-model Red-Team subagent `APPROVE`** before version acceptance.
   - **L2 (Ring-0 Kernel / Ring-1 VM / security, erasure, 2PC invariants)**: Full `npm test` (boundary + fault injection + physical edges + 100k properties + SQLite fuzzing) + **independent cross-model Red-Team subagent `APPROVE`**.
   - **L3 (Milestone Freeze / Tag)**: Full `npm test` + 3-layer end-to-end verification + **independent Red-Team subagent `APPROVE`** + real dogfooding pass + `KERNEL_LIMITS.md` honesty audit.
5. **Definition of Done & Hygiene**:
   - `Done = clean commit + required tier gates green + real verification pass`.
   - Remove merged worktrees & local branches right after merge to prevent disk bloat.

## 3. Merge & Release Authority (Approved by Lev, 2026-12-17)
- **L1 routine changes**: Once all L1 gates pass, the control thread may merge to `main` and report concisely.
- **L2 kernel/contract changes & L3 milestone freezes/tags**: Require explicit Lev sign-off before merging/tagging.
- **Milestone cadence**: Timebox each minor milestone to 1–2 weeks with a real dogfoodable exit criterion, tag on `main`, and start a fresh control thread for the next milestone.
- **Release specifics** (target OS builds, preview channels) live in `docs/RELEASE.md` once packaging starts.
