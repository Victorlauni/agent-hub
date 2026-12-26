---
name: coding-harness
description: Standard coding worker brief, verification, reporting, and review/approval gate. Use when writing a worker brief or reporting a completed code change.
---

# Coding Harness

Use for every delegated code change. Keep briefs concrete and verify before reporting. The `sdlc` skill carries the delivery workflow (scope with criteria + plan/mockup → TDD → gate + QA screenshots → independent review → approval gate).

## Brief template

- **Goal:** one sentence.
- **Scope:** exact files/crates/packages in scope and out of scope.
- **Constraints:** repo rules (e.g. pnpm only, no direct main commits, no silent fallbacks). Model whitelist: only `openrouter/deepseek/deepseek-v4.1-flash-1214`.
- **Acceptance criteria:** numbered `AC1`, `AC2`, … observable, testable checks including at least one regression test that must stay committed. Defined BEFORE implementation starts; verification reports one line per criterion.
- **Plan & UI/UX mockup:** worker reads the approved plan; for UI work the mockup/visual layout is attached or linked before coding. Do not implement before criteria + plan/mockup are approved.
- **Verification commands:** exact commands the worker must run and paste results for.
- **QA & screenshots:** walk the running app/API against each criterion with test data only, save evidence under `<worktree>/tmp/qa/`, and capture after screenshots of every changed screen (before + after if the screen existed). Report screenshot paths.
- **Reporting contract:** changed files + commit, each AC pass/fail with evidence, QA output + screenshot paths, commands run and results, review verdict, blockers, NOT VERIFIED items, and next step.
- **Size check:** if the brief is too big or needs too much context for one pass, split it into small verifiable slices (one commit/check each) or separate workers before starting.

## Acceptance criteria

- All stated behaviors implemented and edge cases covered.
- Criteria defined before work and checked one by one against fresh evidence.
- Plan + UI/UX mockup done before coding for UI changes.
- QA on the running product + UI/UX screenshots captured after implementation.
- Unit/live/formatter/linter/type checks pass, or failures clearly reported with exact errors.
- Regression tests kept in the repo; no tests deleted, skipped, or weakened to pass checks.
- Independent review done via the `subagent` tool with `agent: "reviewer"` (fresh context) for non-trivial changes.
- No unrelated files changed; no direct commits on main/master.
- Secrets never written to repo, logs, or chat.

## Exact verification commands

Run the project's declared gate. Typical baseline:

- JS/TS: `pnpm install`, `pnpm verify` (or `pnpm typecheck && pnpm lint && pnpm test && pnpm build`).
- Rust: `cargo fmt --all -- --check`, `cargo clippy -p <crate> --all-targets -- -D warnings`, `cargo test -p <crate>`.
- Focused live checks where available (e.g. `cargo test -p rusty-ai-sandbox --test live_bwrap`).
- Windows-only: `./verify.ps1` (PowerShell) or the equivalent explicit commands.

## Reporting contract

Report: branch + commit SHA, files changed, acceptance checklist (AC1… each with result/evidence), QA output and screenshot paths, commands run with pass/fail, review verdict and findings addressed, known limitations/environment differences/NOT VERIFIED, and whether the change is ready for review.

## Review & approval gate

- Low-risk routine slices: self-review the full diff line by line.
- Non-trivial changes: fresh blind reviewer (`subagent` tool, `agent: "reviewer"`), briefed with acceptance criteria, diff, QA/screenshot evidence, and verification commands.
- Two failures or an owner stop = halt and report; no review loops.
- Present summary + AC checklist + QA/UI screenshots + diff/PR on a `Needs you` card before merge/deploy to production.
