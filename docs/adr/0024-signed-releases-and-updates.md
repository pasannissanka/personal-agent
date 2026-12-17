---

id: ADR-0024
title: Ship signed, atomic releases with staged, self-testing updates
status: Accepted
date: 2026-12-17
deciders: [maintainer]
source: Implementation doc › Build, release and local dev (release trains, updates and rollback); council round 1 (Operator)
supersedes: []
constraints: [C-22, C-25]
tags: [release, updates, signing]
---

# ADR-0024: Ship signed, atomic releases with staged, self-testing updates

## Context

The node bundle runs as a privileged service on users' machines and updates itself. A forged or downgraded update would bypass every other control; Tauri updater versions before 2.12.0 allowed a forced downgrade to an older signed build (CVE-2026-95625). A failed migration must not strand a user's data.

## Decision

The node ships as one **signed, atomic bundle** (`hostd`, `agentd`, `hn-jail`, `engined`, `llama-server`), updated by the Tauri updater plugin **≥2.12.0 with `requireSignedVersion`** (C-22).

- Staged rollout 1%, 10%, 50%, 100% from a Worker, frozen automatically above a 2% failure rate.
- Boot after update: snapshot the database → expand-only migrations → self-test → commit, or roll back to the previous version and restore the snapshot.
- Signing: Apple Developer ID and notarization; Windows via Store MSIX plus a code-signing certificate for direct download (OV/IV on a cloud HSM, or the SignPath Foundation for OSS; decided in [procurement](../ops/procurement.md)).
- `release.yml` gates every signing secret behind a `release` environment needing maintainer approval; artifacts carry build provenance. The updater key is generated offline with recorded backups ([signing keys](../ops/signing-keys.md)).
- Release trains: node bundle, mobile apps, web and relay, specs and catalog; packs are signed user data, never shipped by CI.

## Options considered

| Option                                                                    | Pros                                           | Cons                                    | Why not                 |
| ------------------------------------------------------------------------- | ---------------------------------------------- | --------------------------------------- | ----------------------- |
| Tauri updater ≥2.12.0, `requireSignedVersion`, staged, self-test (chosen) | Downgrade-proof; automatic freeze and rollback | Signing procurement has long lead times | —                       |
| Updater without `requireSignedVersion` or below 2.12.0                    | No pin to manage                               | Forced downgrade (CVE-2026-95625)       | Security                |
| All-at-once rollout                                                       | Simpler                                        | A bad build reaches every node          | No blast-radius control |

## Consequences

- **Easier:** recovering from a bad release without user action.
- **Harder:** losing the updater key strands every installed node; key custody is an ops duty.
- **Follow-up:** start procurement in phase 0 (risk R4).

## Revisit when

Tauri changes its updater signing model, or Windows signing options for individuals in Sri Lanka change.

## Links

[13-deployment](../architecture/13-deployment.md) · [release runbook](../ops/release.md) · [rollback runbook](../ops/rollback.md) · [ADR-0020](0020-node-runs-as-os-service.md)
