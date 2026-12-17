---

id: ADR-0010
title: Generate UI as signed surface/1 specs, A2UI-shaped
status: Accepted
date: 2026-12-17
deciders: [maintainer]
source: Implementation doc › Generated UI; Clients (store stance); Decision log (UI wire format)
supersedes: []
constraints: [C-15, C-22, C-24]
tags: [ui, surfaces, clients]
---

# ADR-0010: Generate UI as signed surface/1 specs, A2UI-shaped

## Context

Packs need screens and widgets that agents create at runtime, on Android, iOS, web and the Tauri desktop. Agent-written UI code cannot be reviewed, signed or kept within App Store rule 2.5.2, and it would be runtime-minted code. Screens must also render offline from the phone's bundle.

## Decision

Agents never write UI code; they write **`surface/1`** specs: signed JSON naming components from the `homenode.core@1` catalog, drawn by one Expo renderer on every platform.

- Shape mirrors Google's A2UI (flat component list, `root`, string IDs, JSON Pointer bindings) so a bridge stays mechanical; A2UI is a v2 bridge, not the wire format.
- Data only through registered queries; actions only registered command IDs (the command registry sets risk); expressions are a fixed set of formatters and comparators; styling is intents only. A linter rejects violations with repair hints.
- The catalog only grows (semver); the node compiles specs down to each client's catalog version; unknown components use declared fallbacks.
- No downloaded code, no `eval`, no WebView for pack UI (C-15); bundles are signed (C-22).
- Catalog metadata lives in `@hn/spec-schema`, so the host's linter and compile-down need no React (C-24).

## Options considered

| Option                                       | Pros                                               | Cons                                                       | Why not             |
| -------------------------------------------- | -------------------------------------------------- | ---------------------------------------------------------- | ------------------- |
| Own signed `surface/1`, A2UI-shaped (chosen) | Fits our queries, risk classes and offline bundles | Own spec and renderer to maintain                          | —                   |
| A2UI as wire format                          | Existing standard                                  | Does not carry our queries, risk classes or offline slices | Kept as a v2 bridge |
| Agent-written React code                     | Unlimited UI                                       | Unsignable code, store risk, injection surface             | Violates C-15       |

## Consequences

- **Easier:** offline rendering, signing, accessibility checks per component, store review.
- **Harder:** the catalog (about 40 components) and renderer are phase-3 work before any pack screen exists.

## Revisit when

The A2UI bridge is scheduled (v2), or golden intents repeatedly need components outside the catalog.

## Links

[09-generated-ui](../architecture/09-generated-ui.md) · [ADR-0012](0012-single-leader-sync-signed-bundles.md) · [ADR-0015](0015-no-runtime-minted-capabilities.md)
