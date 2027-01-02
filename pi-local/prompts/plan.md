---
description: Create a concise 1-screen slice plan (no markdown files created)
argument-hint: "<goal>"
---
Plan the smallest safe set of slices for: $@

Rules:
- Read only the files needed to plan; do NOT edit code or create root-level `.md` files.
- For single-session tasks, output the plan in chat only. Only update `docs/PLAN.md` in place if the user explicitly asks to persist a multi-session plan.
- Output a compact plan in chat with:
  1. **Goal** (1-2 sentences)
  2. **Slices** (2-5 numbered slices; each slice lists exact files to edit and one verification command)
  3. **Out of scope / risks** (2-3 bullets max)
- Wait for confirmation before editing.
