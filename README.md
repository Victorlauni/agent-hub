# agent-hub

Pi package of shared agent skills plus the portable `pi-local` profile for running local Ollama (`qwen3.5:9b`) safely with Pi.

## Repository Layout

```text
agent-hub/
├── README.md
├── AGENTS.md                  # Repo rules, docs/plans/todos standard, verification
├── package.json               # Pi package manifest exporting ./skills
├── skills/
│   ├── coding-harness/        # Worker brief, model routing, verification gates
│   ├── grill-me/              # Interactive requirements grilling
│   ├── grilling/              # Structured clarification rounds
│   ├── repo-docs/             # Canonical docs, plans, and todos standard
│   ├── sdlc/                  # End-to-end delivery workflow
│   └── software-design/       # Modular design & data integrity principles
└── pi-local/                  # Isolated ~/.pi/local profile for local Ollama Qwen3.5 9B
    ├── README.md
    ├── install.ps1
    ├── settings.json
    ├── AGENTS.md
    ├── extensions/local-guard.ts
    ├── prompts/               # /plan, /step, /verify, /checkpoint, /handoff
    ├── tools/                 # pi-session CLI, RPC daemon, MCP server, eval-9b
    ├── ollama/                # Modelfile + RTX 4070 Ti 90% GPU cap tuner
    └── bin/                   # pi-local.cmd, pi-session.cmd
```

## Install Skills Package

```bash
pi install git:github.com/Victorlauni/agent-hub
```

Or add as a package source in Pi's settings (`packages`).

## Install `pi-local` (Local Ollama Qwen3.5 9B Profile)

See [pi-local/README.md](pi-local/README.md) for full details:

```powershell
powershell -ExecutionPolicy Bypass -File .\pi-local\install.ps1 -TuneOllama
```
