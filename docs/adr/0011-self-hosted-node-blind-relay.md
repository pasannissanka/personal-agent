---

id: ADR-0011
title: Self-host the node; reach devices through a blind relay (Noise IK)
status: Accepted
date: 2026-12-17
deciders: [maintainer]
source: Overview doc › Decision log (Where data lives); Sync › Transport
supersedes: []
constraints: [C-04, C-23, C-24]
tags: [topology, transport, privacy]
---

# ADR-0011: Self-host the node; reach devices through a blind relay (Noise IK)

## Context

The node holds tokens, Gmail and finance text, and every life area's data. A vendor-hosted copy would enlarge the Google CASA surface, the privacy-law exposure and vendor infrastructure cost. Phones still need to reach the node from anywhere, including when the home computer is behind NAT.

## Decision

Raw data and tokens live only on the user's own node; phones and the web reach it through a **blind relay** that forwards ciphertext.

- Transport: Noise IK over WebSocket; devices pair by QR code; revocation removes a device on the node and at the relay.
- The relay (`apps/relay`, a Cloudflare Worker) never holds session keys or sees plaintext (C-23) and imports only `@hn/protocol` and `@hn/spec-schema` (C-24).
- `local_only` data never leaves the node, not even pseudonymized (C-04).
- LAN direct is opt-in; peer-to-peer is a v2 option. The paid cloud standby tier (v2) sees only a pseudonymized capsule.

## Options considered

| Option                                  | Pros                                            | Cons                                | Why not                          |
| --------------------------------------- | ----------------------------------------------- | ----------------------------------- | -------------------------------- |
| Self-hosted node + blind relay (chosen) | Privacy; small CASA surface; small vendor infra | Node may sleep; user runs a service | —                                |
| Cloud                                   | Always on                                       | Vendor holds raw data and tokens    | Privacy, CASA                    |
| Hybrid                                  | Always-on parts                                 | Raw data in two places              | Same objections, more complexity |

## Consequences

- **Easier:** privacy story; vendor cloud cost stays small.
- **Harder:** offline behaviour while the node sleeps ([ADR-0012](0012-single-leader-sync-signed-bundles.md)); relay availability becomes a service target.

## Revisit when

The v2 standby tier or peer-to-peer transport is scheduled.

## Links

[10-transport-and-sync](../architecture/10-transport-and-sync.md) · [privacy](../design/privacy.md) · [ADR-0022](0022-google-scopes-and-casa.md)
