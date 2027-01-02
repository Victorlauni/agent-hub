---
description: Execute one scoped coding slice with verification
argument-hint: "<slice description>"
---
Execute ONLY this single slice: $@

Checklist:
1. Read the exact target file(s) first.
2. Make the smallest clean edit in place (no duplicate script copies, no unsolicited `.md` files).
3. Run the verification command (tests/lint/smoke check) and confirm fresh passing output.
4. Check `git status --short` and `git diff --stat`.
5. Report concisely: files changed, verification command + pass/fail output, and any remaining issue. Stop after 2 failed attempts.
