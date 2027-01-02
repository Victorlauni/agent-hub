# pi-local — Local Ollama (Qwen3.5 9B) Workflow for Pi

An isolated, low-overhead Pi profile (`~/.pi/local`) tuned for running local `qwen3.5:9b` via Ollama without touching your main `~/.pi/agent` cloud setup.

## What's Included

- **Lean profile (`settings.json`, `AGENTS.md`):** Strips heavy frontier-model plugins (`billion-context`, MCP gateway, unrelated global skills) down to core tools (`read`, `edit`, `write`, `bash`, `grep`, `find`, `ls`), cutting Turn-1 context from ~13.3k to ~2.65k tokens and locking `OLLAMA_NO_CLOUD=1`.
- **Hard guardrails + telemetry (`extensions/local-guard.ts`):**
  - Strict `bash` allowlist (auto-allows safe read/inspection, explicit `git`, and standard test/lint/build runners; prompts in TUI and blocks in headless for everything else).
  - Workspace jail on `read`, `grep`, `find`, `ls`, `edit`, and `write`, plus hard blocks on `git config`, deleting `.git`, `git add -A`/`.`, force-push, `> nul`, secret leaks, and unsolicited status/plan markdown sprawl.
  - Built-in `/audit` and `/guard` commands + per-session telemetry JSON.
- **Slice workflow templates (`prompts/`):** `/plan`, `/step`, `/verify`, `/checkpoint`, `/handoff`.
- **Interactive CLI & MCP bridge (`tools/`):**
  - `pi-session run` — resumable turn-by-turn sessions (attach interactively anytime with `pi-local --session <id>`).
  - `pi-session open|send|steer|reply-ui|state|history|close` — live persistent RPC daemon.
  - `pi-session audit <id>` & `pi-session eval` — automated safety, git hygiene, verification, context, and GPU VRAM (≤90%) scorecard.
  - `pi-session-mcp.mjs` — zero-dependency stdio MCP server exposing the same session controls.
- **Ollama RTX 4070 Ti (12 GB) tuning (`ollama/`):** `OLLAMA_FLASH_ATTENTION=1`, `OLLAMA_KV_CACHE_TYPE=q8_0`, `OLLAMA_GPU_OVERHEAD=1.5 GiB`, `LLAMA_ARG_FIT_TARGET=1536`, `OLLAMA_NUM_PARALLEL=1`, `qwen3.5-code:9b` at 128K context (`num_ctx=131072`, `temperature=0.6`, `presence_penalty=0.5`).

## Install (Windows)

```powershell
powershell -ExecutionPolicy Bypass -File .\pi-local\install.ps1 -TuneOllama
```

To install/update only the Pi profile without restarting Ollama:

```powershell
powershell -ExecutionPolicy Bypass -File .\pi-local\install.ps1
```

## Quick Usage

```powershell
# Interactive 100% local session
pi-local

# Drive a resumable local session from CLI / another agent
pi-session run --session fix-1 --cwd . "/step Fix failing unit test"
pi-session audit fix-1 --cwd .

# Run the 5-case guardrail + coding + VRAM benchmark
pi-session eval
```
