---
description: Run verification checks and inspect git cleanliness
argument-hint: "[verification command]"
---
Run a clean verification pass now:
1. Run `${1:-the project's test/check command}` and report exact exit code and key output.
2. Run `git status --short` and `git diff --stat`.
3. Flag any untracked junk (`nul`, `__pycache__`, `*.pyc`, stray `.md` files) or unintended edits.
4. Do NOT edit files or commit during `/verify` unless asked.
