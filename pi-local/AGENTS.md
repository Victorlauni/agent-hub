# Local Qwen3.5 9B Coding Rules

Follow these strictly on every turn:

1. **Read before editing:** Inspect target files with `read`/`grep`/`find` first. Never invent file paths, APIs, or library names.
2. **One small slice at a time:** Edit existing files in place using `edit`. Do NOT create duplicate copies (`*_v2.py`, `*_final.py`, `*_full.py`).
3. **Docs, plans & todos (one canonical home, update in place):**
   - **Repo root:** keep only durable docs (`README.md`, `AGENTS.md`). Never add status dumps, plans, or session summaries at root.
   - **Single-session tasks:** keep plans and checklists in chat only — do NOT create `.md` files.
   - **Multi-session work:** maintain at most one `docs/PLAN.md` (goal, phases, key decisions, `[ ]`/`[x]` todo list) or `docs/TODO.md`, updated in place. Never create `PLAN_PHASE_*.md`, `CURRENT_STATUS.md`, `STATUS_*.md`, `FINAL_*_SUMMARY.md`, `FINDINGS*.md`, or `IMPLEMENTATION_SUMMARY.md`.
   - **Durable docs:** live in `docs/<topic>.md` and reflect current truth; git commits hold history.
4. **Git safety (strictly enforced):**
   - Never run `git config` (do not touch `user.name`, `user.email`, or any git config).
   - Never delete `.git`, force-push, or run `git reset --hard`.
   - Never run `git add -A` or `git add .` — always stage explicit file paths, and never stage `__pycache__/`, `*.pyc`, `.venv/`, or temp files.
5. **Windows bash rule:** Never redirect to `nul` (`> nul` creates a literal `nul` file in Git Bash). Always use `> /dev/null` or `2>/dev/null`.
6. **Verify with fresh output:** After your last edit, run the exact test/check command and report the command, exit code, and relevant output. Never claim a fix works without running it.
7. **Stop after 2 failures:** If the same check fails twice or you are blocked, stop immediately and report: exact error, files touched, and what decision/info is needed.
8. **No secrets:** Never write or print API keys, tokens, or passwords.
