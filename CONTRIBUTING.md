# Contributing to Silan

Thanks for your interest in contributing to **Silan**.

Silan is maintained by a small team on top of open-source [T3 Code](https://github.com/pingdotgg/t3code). Because review bandwidth is our main bottleneck, **we accept bug-fix pull requests only**. New features must start in [GitHub Discussions](https://github.com/K1ym/Silan/discussions) and are accepted for implementation only after discussion approval.

## The best way to help

- **Report bugs:** Open an issue on [GitHub Issues](https://github.com/K1ym/Silan/issues) with your Silan version, Linux distribution and architecture (`x86_64` or `arm64`), reproduction steps, and sanitized logs from `~/.silan/userdata/logs`.
- **Propose new features in Discussions:** Share feature ideas, UX proposals, or new platform/provider requests in [GitHub Discussions](https://github.com/K1ym/Silan/discussions) before writing code.
- **Help triage open issues and PRs:** Link duplicates, confirm whether an issue still reproduces on the latest release, or test an open bug-fix PR and comment with what you observed.

## Rules for a PR

<a id="prior-approval"></a>

### Bug fixes only (new features require Discussion approval)

Pull requests must fix a bug—such as a crash, regression, broken user flow, real performance defect, or inaccurate documentation.

Unsolicited pull requests for new features, UI overhauls, new coding providers, architecture overhauls, new auth/connection schemes, or new OS targets will be closed. If you want to build a new feature:

1. Start a thread in [GitHub Discussions](https://github.com/K1ym/Silan/discussions) describing the problem and proposed design.
2. Wait for maintainer approval in that discussion before opening a PR.
3. Link the approved discussion in the PR description.

For small fixes to an obvious bug, no prior issue is required. For larger or non-obvious fixes, link the GitHub issue that demonstrates the bug.

<a id="one-problem"></a>

### One problem per PR

Fix one underlying problem per PR. Include every change that fix requires across contracts, server, clients, tests, and documentation. Keep unrelated refactors, cleanups, or second fixes in separate PRs.

<a id="verification"></a>

### Show that it works

Explain how you reproduced the problem, how you verified the fix, and what you observed. "Tests pass" alone is not enough evidence:

- **Logic, state, or protocol fixes:** Add a focused test that fails before the fix and passes after.
- **UI or visual changes:** Attach clear before/after screenshots (or a short recording for motion or timing changes) to the PR. Never commit PR-only screenshots into the repository.
- Run `vp run check:changed` before pushing.

## Built on T3 Code

Silan is built on [T3 Code](https://github.com/pingdotgg/t3code) under the MIT License. Keep upstream copyright and license notices intact and avoid unnecessary churn that complicates upstream sync.

## Bans

Accounts that spam automated PRs/issues, repeatedly ignore review scope, or evade closure rules may be banned from contributing.

## Local setup

See the [development runbook](docs/operations/development.md#first-checkout).
