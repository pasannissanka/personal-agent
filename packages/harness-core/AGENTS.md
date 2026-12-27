# @hn/harness-core — Harness runtime library: loop, context, tool-name grammar, subagents, hook event emission

Zone: runtime · Workstream: WS04 · Active from: P1 · Status: loop v0 with the context layers, the list of agents, typed answers and compaction; hook events are stubs

## Purpose

Harness runtime library: loop, context, tool-name grammar, subagents, hook event emission.

## Owns / does not own

Owns: runtime logic used by agentd and evals. Does not own: policy enforcement (host kernel).

## May import / must not import

May import: spec-schema, validate, llm, log. Must not import: protocol, bun:sqlite, keychain, child_process (C-01, C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- NEVER enforce policy here; hooks only emit events (C-12).
- Subagents flat; maxSpawnDepth=1 (C-11).
- Untrusted text enters context via fenceUntrusted only (C-29). So do the user's and the agent's notes (C-19).
- The host filters the layers by clearance; what it sends goes in, in the order of `context/layers.ts` (C-04).

- With an `output_schema` the loop hands in the answer itself and goes on when the host refuses it. The host checks and counts the tries (ADR-0049); never do it here.
- A run pauses with our version around the SDK's own state; raise it with every change that an older state breaks (ADR-0034).
- `runLoop` never rejects and gives error codes only, never a message (C-26).
- `loop/compact.ts` changes only what a request holds, never the SDK's own history. A call stays with its result, and a summary is data (C-29).
- `loop/args.ts` repairs only what the schema cannot allow as text, and before anyone else sees the call (C-13). It is no check: the host has that.
- NEVER put a prompt here: the run's `instructions` bring it (C-27, ADR-0044).

## Commands

- `pnpm --filter @hn/harness-core typecheck|test|lint`

## Tests

Vitest, colocated `src/**/*.test.ts`. The loop runs against `ScriptedModel`; agentd's tests add FakeHost and ReplayProvider.

## Read first

docs/architecture/02-harness.md, 03, 04; ADR-0001, ADR-0014
