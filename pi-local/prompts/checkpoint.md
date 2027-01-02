---
description: Safely stage explicit files and commit verified work
argument-hint: "[commit message]"
---
Prepare a safe checkpoint commit${1:+ with message: "$1"}:
1. Run `git status --short` and `git diff --stat`.
2. Verify no junk files (`nul`, `__pycache__/`, `*.pyc`, secrets, unsolicited `.md` reports) are included.
3. Stage ONLY the intended source/test files by explicit path (`git add <file1> <file2> ...`). NEVER run `git add -A`, `git add .`, or `git config`.
4. Verify `git diff --cached --stat`, then commit with a clear message.
5. Report the commit hash and `git status --short`.
