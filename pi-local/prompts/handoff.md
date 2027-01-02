---
description: Produce a structured handoff summary for a frontier model or next session
argument-hint: "[focus or blocker]"
---
Write a compact, factual handoff block in chat (do NOT write a markdown file)${1:+ focused on: $1}:

```markdown
## Handoff
- **Goal:**
- **Branch / HEAD:** (run `git rev-parse --abbrev-ref HEAD && git rev-parse --short HEAD`)
- **Files modified:** (from `git status --short`)
- **Last verification run:** (exact command + pass/fail)
- **What works:**
- **Blocker / Next slice:**
```

Keep it under 25 lines and include only verified facts from tool output.
