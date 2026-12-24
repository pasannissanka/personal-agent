# @hn/llm — Model provider abstraction (OpenAI Agents SDK behind it), tiers and routing, recorded-response provider

Zone: runtime · Workstream: WS04 · Active from: P1 · Status: in use

## Purpose

Model provider abstraction (OpenAI Agents SDK behind it), tiers and routing, recorded-response provider.

## Owns / does not own

Owns: llm transport, `GatewayProvider`, `ReplayProvider`, the cassette format and key. Does not own: routing config (host-owned), recording and cassette files (`evals`).

## May import / must not import

May import: spec-schema, log. Must not import: other @hn packages (C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- Code uses model tiers, never model IDs (C-27).
- Network only through src/transport (C-03): one socket, a fixed list of headers, no redirects, no key.
- Depend on `@openai/agents-core` and `@openai/agents-openai`, never the `@openai/agents` umbrella: it registers a trace exporter on import. Every provider calls `silenceSdk()` first (C-20). `silenceSdk` is public so that agentd can call it at startup too (C-20).
- A job uses only its own fallback list; an empty list is `llm.queued`, never a cloud call (C-04).
- `LlmError` never carries prompt text, model output or a provider's error text (C-26).
- A change to `recordedRequest` or `hashesOf` invalidates every cassette.

## Commands

- `pnpm --filter @hn/llm typecheck|test|lint`

## Tests

Vitest, colocated `src/**/*.test.ts`. `*.bun.test.ts` runs under `bun test`: only Bun's fetch takes a Unix socket.

## Read first

docs/architecture/02-harness.md; ADR-0005, ADR-0025
