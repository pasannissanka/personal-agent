Status: target design (v1) · Implemented: the node bundle, unsigned; the systemd unit on Linux and the task on Windows, each with a starter that goes back once; the Docker image, built from the repository

# 13 — Deployment

The node ships as **one signed, atomic bundle** that runs as an **OS service**. The Tauri desktop app installs and updates it but is not its parent process, so quitting the tray never stops the node ([ADR-0020](../adr/README.md#adr-0020)). Release procedures are in [ops/release.md](../ops/release.md) and [ops/rollback.md](../ops/rollback.md).

## Node bundle

| Binary         | Built from       | Build                                          |
| -------------- | ---------------- | ---------------------------------------------- |
| `hostd`        | `apps/host`      | `bun build --compile` single binary            |
| `agentd`       | `apps/agentd`    | `bun build --compile` (or Node, per spike (b)) |
| `hn-jail`      | `crates/hn-jail` | Cargo, per target                              |
| `engined`      | `crates/engined` | Cargo with feature `cpsat`                     |
| `llama-server` | llama.cpp        | Prebuilt                                       |

All five are versioned and replaced together. `pnpm --filter @hn/desktop bundle` builds the first four and `hn` for its own machine, unsigned, with licence texts and a manifest of hashes; `llama-server` is not in it yet. CP-SAT is in the Linux bundle only, elsewhere engined is the skeleton. Targets: `aarch64-apple-darwin`, `x86_64-apple-darwin`, `x86_64-pc-windows-msvc`, `aarch64-pc-windows-msvc` (tier 2), `x86_64-unknown-linux-gnu`, `aarch64-unknown-linux-gnu` ([ADR-0003](../adr/README.md#adr-0003)).

## Install shapes

| Shape                     | Service manager            | Notes                                                                                                                                                                                                                                                                 |
| ------------------------- | -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| macOS                     | launchd (per-user service) | Signed with Apple Developer ID, notarised                                                                                                                                                                                                                             |
| Windows                   | Task at the user's logon   | For the current user, without an administrator ([ADR-0054](../adr/README.md#adr-0054); replaces the Windows Service). Microsoft Store MSIX, plus an OV or cloud-HSM certificate for direct download; children run as hostd's user, each in an AppContainer (ADR-0052) |
| Linux                     | systemd (user unit)        | `.deb`, files owned by root; unit with `Delegate=`; children run as hostd's user (ADR-0041)                                                                                                                                                                           |
| Docker (NAS, home server) | Container                  | Non-root `homenode` user, no capability, and three rights for the jail ([ops/docker.md](../ops/docker.md)); no local model on a Raspberry Pi                                                                                                                          |
| Desktop app               | —                          | Tauri 2 tray: autostart, starts and supervises the service, keychain bridge, socket bridge, pairing QR, connector install cards                                                                                                                                       |

Hardware: 8 GB RAM minimum, 16 GB recommended for local models. Nodes without local models (Pi, NAS) get no Gmail connector and rules-only triage, or an opt-in redacted cloud fallback.

## Versions and the starter

Decided in [ADR-0054](../adr/README.md#adr-0054). Each version is a complete folder that never changes, and the installer only adds one. The starter, a small program outside these folders, runs the newest version that has not failed. It goes back once when a new version cannot start or ends with `store.rolled_back` ([when, and what the user sees](../ops/rollback.md#a-node-that-goes-back-by-itself)). hostd marks its version as good when it serves, in `version-marks` in the data directory. systemd or the Windows task starts the starter, so this works without the tray.

Without a login, a node runs on Linux only with lingering and a node key from outside the keyring, on Windows not at all, and in Docker always.

## Boot sequence after an update

```mermaid
flowchart LR
  A[new bundle installed] --> B[snapshot DB]
  B --> C[apply expand-only migrations]
  C --> D[self-test]
  D -- pass --> E[commit: mark version good]
  D -- fail --> F[restore DB snapshot]
  F --> G[roll back to previous bundle]
```

`openStore` does everything up to the restored snapshot, and a start that was cut off goes on from the files it finds ([ADR-0048](../adr/README.md#adr-0048)). Going back to the previous bundle is the work of the starter. Docker has none: there you start the previous image.

A pack that fails validation at boot is disabled, never crashes the node.

## Release trains

| Train             | Contents                                      | Channel                                                                                           |
| ----------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Node bundle       | hostd, agentd, hn-jail, engined, llama-server | Tauri updater; staged 1% → 10% → 50% → 100% from a Worker; frozen automatically above 2% failures |
| Mobile apps       | Android, iOS                                  | Play and App Store (Expo EAS builds)                                                              |
| Web and relay     | Web client, Cloudflare Worker                 | Continuous deploy                                                                                 |
| Specs and catalog | Schema and catalog versions                   | Inside node and client releases; clients report their catalog version                             |
| Packs             | Agent-authored registry objects               | Signed user data on the node; never shipped by CI                                                 |

## Updates

- Tauri updater plugin **≥ 2.12.0** with `requireSignedVersion` on; earlier versions allowed a forced downgrade to an older signed build (CVE-2026-95625) ([C-22](../../CONSTRAINTS.md#c-22)).
- All artifacts are signed; the updater verifies signatures before install. Signing keys: [ops/signing-keys.md](../ops/signing-keys.md).
- Signing procurement (Apple, Windows certificate) starts in phase 0 because it takes weeks ([ops/procurement.md](../ops/procurement.md)).

## Backups and support

- Nightly encrypted backup to the user's own storage, recoverable with a 12-word code the vendor never sees.
- **Doctor** screen with one-tap fixes: re-authorise a connector, test the relay, download the local model, re-pair a device; also reports sandbox primitives that refused a child ([07](07-sandbox-and-egress.md)).
- Operational signals that leave the node are limited; see [design/privacy.md](../design/privacy.md#what-leaves-the-node).

## CI and release pipeline

- Pull requests: Linux, affected packages only (Turbo `--affected`, Cargo alongside). CI jobs: `changes`, `ts`, `rust`, `guard`, `jail`, `secrets`, and the aggregator `ci-ok` (the only required check).
- The `jail` job runs on Linux, macOS and Windows, on PRs touching `crates/hn-jail/**`, `apps/host/src/{launcher,egress,transport}/**` or anything else the jail tests use (the `jail` filter in `ci.yml`), or labelled `ci:full`; the six-target matrix runs nightly. Tests that need the real jail run only where `hn-jail` has a backend: Linux and Windows now, macOS from WS03-P1-03. There `hn-jail` refuses to start a child until then.
- `ci-ok` accepts a skipped `ts`, `rust`, `jail`, `desktop` or installer job only when `changes` says that the job has nothing to check. Every other job must pass.
- A draft PR runs only the short jobs `changes`, `guard`, `jail-matrix`, `secrets` and `ci-ok`. If it changes code, `ci-ok` fails until the PR is marked ready for review, which starts the other jobs.
- After a merge, `main` runs only the short jobs. The long ones (`jail`, `desktop`, the installers) run there when the Rust dependencies or toolchain change, to renew the caches that PRs start from. A PR need not be based on the newest `main`, so two green PRs can still break it together. The nightly finds that for the jail. For the desktop app and the installers, the next PR that touches them does, or a full run started by hand on `main` (`workflow_dispatch` of `ci`), which a release needs. A merge that changes only `docs/**` or Markdown files of the root starts no `ci` run. CodeQL leaves out drafts and changes that are only Markdown or `docs/**`.
- Release (tags): signed and notarised installers for macOS (arm64, x64), Windows and Linux; Docker image (built nightly now, pushed nowhere); EAS builds; web export and relay Worker deploy from the same pipeline. Signing jobs are gated by a protected `release` environment.

## Local development

- `pnpm dev` starts everything through `mprocs`: hostd, agentd, engined, llama-server with a small model, a local relay emulator, Expo and the Tauri shell.
- In dev, agentd may run unjailed with `HN_DEV_UNJAILED=1` (loud banner; refused when `CI=true`; inert in release builds). CI always runs agentd jailed ([C-07](../../CONSTRAINTS.md#c-07)).
- Toolchains pinned with `mise`; Git hooks through `lefthook`. Setup: [guides/dev-setup.md](../guides/dev-setup.md).
- A replay model provider and recorded IPC transcripts let most tests run without a model or network ([14](14-testing-and-evals.md)).

Decisions: [ADR-0003](../adr/README.md#adr-0003), [ADR-0020](../adr/README.md#adr-0020), [ADR-0023](../adr/README.md#adr-0023), [ADR-0024](../adr/README.md#adr-0024) · Constraints: [C-07](../../CONSTRAINTS.md#c-07), [C-22](../../CONSTRAINTS.md#c-22), [C-25](../../CONSTRAINTS.md#c-25)
