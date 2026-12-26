---
name: software-design
description: Core software design principles — SOLID, ACID/data integrity, modular boundaries, cohesion and coupling, naming, error handling. Use when designing, implementing, refactoring, or reviewing code.
---

# Software design principles

Pragmatic rules, not ceremony. Apply what fits the change and cite only the ones that changed a decision.

## Modular design and boundaries

- Group code by domain responsibility, not by technical layer. Files that change together live together; each module has one clear responsibility and a small public surface.
- Hide internals. Callers depend on the module's interface, not its implementation. Do not expose mutable state or helpers just because another file needs one field.
- Dependency direction points inward: domain logic does not import UI/DB/framework code. Boundaries sit where external data enters (HTTP, files, env, CLI, DB rows) — validate/parse there, then trust internal types.
- Keep business logic pure and side-effect free where practical; push I/O, clock, randomness, and mutation to thin adapters so logic is testable.
- Split a module when it has multiple reasons to change or a file becomes hard to hold in context. Do not split prematurely into one-function files.

## SOLID (pragmatic)

- Single responsibility: one reason to change per module/class/function.
- Open/closed: extend through composition, parameters, or registries — not by adding speculative hooks for imagined cases.
- Liskov: subtypes/fakes must honor the same contract; don't surprise callers.
- Interface segregation: small interfaces at seams; do not force callers to depend on methods they don't use.
- Dependency inversion: depend on abstractions at external boundaries (storage, network, clock) so tests and real adapters can swap.

## ACID and data integrity

- Any multi-step state change that must succeed or fail together runs inside a transaction; never leave half-written state on error.
- Writes to files are atomic where it matters: write temp + rename, not partial overwrite.
- Design retried/duplicated operations to be idempotent and converge to the same final state; guard against double-apply.
- Make illegal states unrepresentable in types/validators; validate at boundaries, not with scattered checks. If two actors can write the same state, separate ownership before adding locks.
- Migrations and schema changes are reversible or sequenced (expand → migrate → contract) so no step leaves the system broken.

## Simplicity and clarity

- YAGNI: implement the requested behavior, not a reusable framework. Three similar lines beat a premature abstraction (rule of three).
- DRY applies to knowledge, not incidental code shape. Prefer deletion before addition; remove dead weight before building on it.
- KISS: fewer layers, less hidden state, shallow call chains. A one-caller wrapper that only forwards is noise.
- Name things after what they mean in the domain. Comments explain why, not what.
- Handle errors at the boundary where you can act on them. Fail loudly and specifically; do not swallow or mask errors.
- Tests assert observable behavior through the public boundary, not private implementation details. One clear test per behavior; tests stay in the repo.

## Applying it

- In a plan: name the boundary, the data shape, and where state/validation lives before writing code.
- In review: flag violated boundaries, hidden shared state, missing transaction/idempotency, speculative abstraction, and unclear names as findings with a concrete fix — skip philosophical preferences.
