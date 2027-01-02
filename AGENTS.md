# agent-hub — Contributor & Agent Rules

- **Public repository — zero secrets or machine-specific paths:** Never commit API keys, tokens, emails, `auth.json`, session transcripts, or hardcoded `C:\Users\<name>` paths.
- **Docs, plans & todos (follow `skills/repo-docs/SKILL.md`):**
  - Keep root docs minimal (`README.md`, `AGENTS.md`).
  - Keep single-session plans in chat only; multi-session plans/todos live in a single `docs/PLAN.md` (and optional `docs/TODO.md`), updated in place.
  - Never create `PLAN_PHASE_*.md`, `CURRENT_STATUS.md`, `FINAL_*_SUMMARY.md`, or `IMPLEMENTATION_SUMMARY.md` sprawl files.
- **Verification before push:**
  - Verify `pi-local/install.ps1` runs cleanly and `pi-session eval` passes when modifying `pi-local/`.
  - Confirm `git status` and `git diff` contain no secrets or untracked runtime artifacts.
