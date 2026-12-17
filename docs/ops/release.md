# Release runbook

Owner: WS10. Stub workflow: `.github/workflows/release.yml`. Decisions: ADR-0024 (signed releases and updates), ADR-0003 (six targets).
Until P2 the workflow builds **unsigned** artifacts with build provenance and never publishes. Signing and publish jobs carry `if: false`.

## Pre-release checklist

- [ ] `main` is green: `ci-ok` and the last `nightly` on all six targets (tier 2 `aarch64-pc-windows-msvc` may be red; see ADR-0003)
- [ ] No open issue labelled `nightly-failure` or `risk:security` against the release milestone
- [ ] `specs/CHANGELOG.md` and every prompt changelog (`packs/core`, C-27) are current; spec versions bumped where needed
- [ ] Migrations are backward-compatible with N-1 (rollback depends on it; see `rollback.md`)
- [ ] `cargo deny check` and the OSV scan are clean or each exception has a linked issue (C-25)
- [ ] Version bumped in one commit; tag is `vMAJOR.MINOR.PATCH` (prereleases `-rc.N`)
- [ ] Signing prerequisites in place (`procurement.md`); updater key reachable (`signing-keys.md`)

## Cut a release

1. Create the tag from `main`: `git tag -s vX.Y.Z -m "vX.Y.Z" && git push origin vX.Y.Z` (tag ruleset: owner only).
2. `release.yml` builds the six targets, attests provenance (`actions/attest-build-provenance`) and uploads artifacts.
3. P2+: `sign-macos` (codesign with hardened runtime, `notarytool submit --wait`, staple) and `sign-windows` run under `environment: release`, which needs your approval and gates every signing secret.
4. Verify on a clean machine per OS: install, first run, self-test, update from N-1.
5. The workflow creates a **draft** GitHub Release. Review notes, then publish by hand. Publishing is never automated.
6. Staged rollout of the updater manifest: start with a small cohort, watch `slos.md` signals, widen. Freeze the rollout if failures exceed 2%.
7. Record the release in `docs/plan/STATUS.md`.

## Verify an artifact (anyone)

`gh attestation verify <file> --repo OWNER/REPO` checks provenance. The updater verifies the minisign signature itself (C-22, `requireSignedVersion`, Tauri updater >= 2.12.0).

## Dry run

`workflow_dispatch` with `dry_run: true` builds and attests only. Run it after any change to build tooling, `bun` or Rust pins, and at the end of P0.

## Secrets (names only; values live in the `release` environment)

`APPLE_*` (Developer ID cert, App Store Connect API key for notarytool), `WINDOWS_SIGN_*`, `TAURI_SIGNING_PRIVATE_KEY` (+ password), `CLOUDFLARE_API_TOKEN` (scoped per Worker), `EXPO_TOKEN`. None are set in v1 bootstrap. Never echo them; logs are C-21 territory.
