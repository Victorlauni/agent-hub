---
name: sdlc
description: Delivery workflow for any non-trivial coding task — define acceptance criteria and a plan + UI/UX mockup before coding, TDD with tests kept in the repo, verify with real commands, QA the running product with screenshots, independent review through the subagent tool, then commit/ship and report. Use for feature, bugfix, refactor, or migration work.
---

# SDLC workflow (pi, tailored from PWD vstack)

Lean version of the PremierWheelsDirect vstack flow adapted to our Orca + pi setup. Keep the three hard gates below; skip the extra ceremony (no stacked PRs, no plan-checker agent, no ticket-planner machinery unless the repo needs it).

## Hard gates

1. **Acceptance criteria first:** Before any implementation starts, write 2–6 observable, testable acceptance criteria (`AC1`, `AC2`, …) into the Orca Item description/done-means and the worker brief. Every criterion names a result someone can see or test. Verification later is a checklist against these exact criteria — no moving goalposts.
2. **Plan + UI/UX mockup before code:** Before editing code, produce a short plan (scope, out of scope, module/data shape, test seam, verification commands) and, for any visible UI change, a UI/UX mockup (Orca inline HTML visual using the repo's existing design tokens/layout). The coordinator/owner approves the criteria, plan, and mockup before implementation begins. A no-UI task only needs the plan. Quick one-file fixes may use a one-line plan and one acceptance line.
3. **QA + UI/UX screenshots before approval:** After implementation and the automated gate, run the real app/API as a user and check each acceptance criterion with evidence. For every changed screen, capture an "after" screenshot with test data only (and a "before" screenshot when the screen already existed); publish them with the acceptance checklist. Not verified items must be listed explicitly with the reason; passing tests are not a substitute for QA.

## 1. Scope

- Read the repo's `AGENTS.md` / `CLAUDE.md` / `README.md` / `design.md` for build, test, style, and design-token rules.
- State the goal in one sentence, the smallest change that meets it, and out-of-scope items.
- If requirements are genuinely ambiguous and a human is present, use the `grilling` skill (one numbered round, recommended answers). If autonomous with no human, record open questions and recommended assumptions in the plan and report them.
- Write acceptance criteria as a checklist before implementation:
  - `[ ] AC1: <observable result; failing input where it matters>`
  - `[ ] AC2: ...`
  - Include a regression-test requirement for bugs and a real/pre-existing input where possible.
- Write the plan: files/surfaces in and out of scope, module boundary, data shape, validation/state location, atomic/idempotent state changes, test seam, exact verification commands.
- For UI work, build the mockup before coding: layout, components, states (empty/loading/error/dark/light), and mobile behavior using existing repo design tokens. Present mockup + plan + criteria for approval. Do not start implementation before approval.
- **Break it down:** if the task is too large for one pass, split into small slices that each end in a runnable check; one slice per worker when needed. Write plans/findings to files instead of carrying everything in context.

## 2. Implement (TDD)

- Write the test first at the highest existing seam, using real or pre-existing input cases (not only invented fixtures). Confirm it fails for the right reason, implement the minimum, then refactor.
- **Keep tests in the repo.** Never delete, skip, or weaken a regression test to make checks pass, and never write throwaway tests you later remove. Every bugfix leaves a regression test on a concrete input.
- Do not add abstractions, dependencies, options, or files the plan does not need. Stay in scope. Respect module boundaries (validate at edges, pure domain logic, interfaces at external boundaries) and keep state changes atomic/transactional and retry-safe.
- Batch independent reads/searches/commands. Commit in small coherent units on the feature branch (never `main`/`master`). No debug artifacts or unrelated changes.

## 3. Verify (gate + QA + screenshots)

- Run the exact declared commands (tests, typecheck, lint, format, build, e2e). Show commands and results. Evidence = fresh command output; never claim done/fixed/passing without it.
- For a bug: reproduce first, find the first step that goes wrong, fix there. Halt and report after two failed attempts on the same failure.
- **QA as a user:** run the actual app/API (or repo verify skill), walk each acceptance criterion including one input that must fail, and record the output in `<worktree>/tmp/qa/`.
- **UI/UX screenshots:** use Playwright (or the repo's existing e2e setup) to capture each changed screen in light + dark/mobile as relevant, using test data only. Save to `<worktree>/tmp/qa/*.png` and show them with the checklist before merge approval. If the screen could not be run, say `NOT VERIFIED: <reason>`.
- Any measured number (perf, size, speedup) must name how it was measured and what limits it.

## 4. Independent review

Before declaring done, get a fresh reviewer with no memory of writing the code:

- Call the `subagent` tool with `agent: "reviewer"` and a task containing: goal, acceptance criteria checklist, commit range or changed files, QA/screenshot evidence paths, and exact verification commands. Do not skip for non-trivial changes, even when confident.
- Address every blocking finding with a new commit and re-run verification. Report non-blocking notes instead of silently ignoring them.
- For a trivial docs-only or one-line change, review the full diff yourself line by line.

## 5. Ship and report

- If a remote exists, push the feature branch and open a PR whose body has `## Why`, what changed, `## Acceptance` (each criterion checked with what was done → what happened), `## QA screenshots` (if UI), and `## Verification` with exact commands and results. Never commit to main/master, never force-push shared branches, never merge or deploy without the owner's Orca approval gate.
- Final reply: goal, branch + commit SHA(s), files changed, acceptance checklist with evidence (including QA output and screenshot paths), commands run with pass/fail, review verdict + findings addressed, assumptions/limitations/NOT VERIFIED, next step (ready for review / blocked on X). Keep it concise and evidence-backed.

## Stop and ask

- Merge, deploy, release tag, or push to protected branches.
- New dependency or ADR / settled architecture change.
- Dropping or narrowing an agreed acceptance criterion or behavior.
- Three failed fixes for the same failure.
