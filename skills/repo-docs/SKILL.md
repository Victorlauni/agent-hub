---
name: repo-docs
description: Canonical repository structure for durable docs, multi-session plans, and todo checklists. Use when creating, updating, or cleaning up README, AGENTS, planning docs, or TODO lists so repos stay clean and free of markdown sprawl.
---

# Repo Docs, Plans & Todos Standard

**Core principle:** One canonical home per concern. Docs record **current truth**; git commits record **history**.

## Canonical Layout

```text
repo/
├── README.md          # Durable: what the repo is, setup, run & test commands
├── AGENTS.md          # Durable: agent rules, repo map, exact verification commands
└── docs/
    ├── PLAN.md        # Active multi-session roadmap, key decisions, and [ ]/[x] checklist
    ├── TODO.md        # Optional: split out only when backlog outgrows PLAN.md
    └── <topic>.md     # Durable living specs (e.g. architecture.md, protocol.md)
```

## Rules

1. **Keep the repo root clean:** Only durable root docs (`README.md`, `AGENTS.md`, optional `CHANGELOG.md`). Never put plans, status dumps, session summaries, or experiment logs in the repo root.
2. **Single-session tasks stay in chat:** Do not create `.md` plan or status files for tasks that finish in one session.
3. **Multi-session plans & todos update in place:** Maintain at most one `docs/PLAN.md` (with an inline `## Todo` checklist) or `docs/TODO.md`. Check off `[x]` items and prune finished milestones in place instead of spawning new files.
4. **Never create sprawl files:** Do not create `PLAN_PHASE_*.md`, `CURRENT_STATUS.md`, `STATUS_*.md`, `FINAL_*_SUMMARY.md`, `FINDINGS*.md`, `IMPLEMENTATION_SUMMARY.md`, or `*_v2.md` / `*_final.md` duplicates.
5. **Durable docs reflect current truth:** Put living specs under `docs/<topic>.md`, update them in place when code changes, and delete obsolete docs.
6. **Scratch & experiment outputs:** Put temporary logs/notes in a gitignored `.scratch/` or `tmp/` folder, fold the 3–5 line conclusion into `docs/PLAN.md` or the commit message, and remove the scratch file.
7. **Never commit session-recap files:** Git history and PR descriptions hold what happened; repo docs hold what is true now.
