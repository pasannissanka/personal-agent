# @hn/tool-egress-audit — Audits that egress goes through the host gateway and data-class rules hold

Zone: dev · Workstream: WS03 · Active from: P1 · Status: stub

## Purpose

Audits that egress goes through the host gateway and data-class rules hold.

## Owns / does not own

Owns: this CLI. Does not own: the inputs it checks.

## May import / must not import

May import: spec-schema (C-24). .dependency-cruiser.cjs is authoritative.

## Invariants

- Enforces C-03 and C-04 statically and from audit logs.

## Commands

- `pnpm --filter @hn/tool-egress-audit typecheck|test|lint`

## Tests

Vitest, colocated `src/**/*.test.ts`. Stub test asserts PACKAGE_NAME only.

## Read first

docs/architecture/07-sandbox-and-egress.md; ADR-0018
