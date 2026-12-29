# Release runbook

Owner: WS10. Workflow: `.github/workflows/release.yml`. Decisions: ADR-0024 (signed releases and updates), ADR-0003 (targets), ADR-0054 (the node bundle).
The workflow builds the **unsigned** node bundle with build provenance and never publishes. The installers are not part of it yet: the CI job `installers` builds them as unsigned test builds that stay in the run ([how](../../apps/desktop/README.md#the-installers)). The signing and publish jobs exist and carry `if: false` until there are certificates.

| Target                                                  | Bundle                                         |
| ------------------------------------------------------- | ---------------------------------------------- |
| `x86_64-unknown-linux-gnu`, `aarch64-unknown-linux-gnu` | yes, with CP-SAT                               |
| `x86_64-pc-windows-msvc`                                | yes, with the skeleton solver                  |
| `aarch64-apple-darwin`, `x86_64-apple-darwin`           | not yet: it follows with the macOS jail        |
| `aarch64-pc-windows-msvc`                               | not in v1 ([OQ-09](../plan/open-questions.md)) |

## Pre-release checklist

- [ ] `main` is green: `ci-ok` of a full run started by hand on the commit to tag (`ci`, "Run workflow") and the last `nightly` on all six targets (tier 2 `aarch64-pc-windows-msvc` may be red; see ADR-0003)
- [ ] No open issue labelled `nightly-failure` or `risk:security` against the release milestone
- [ ] `specs/CHANGELOG.md` and every prompt changelog (`packs/core`, C-27) are current; spec versions bumped where needed
- [ ] Migrations are backward-compatible with N-1 (rollback depends on it; see `rollback.md`)
- [ ] `cargo deny check` and the OSV scan are clean or each exception has a linked issue (C-25)
- [ ] Version bumped in one commit, the same in `apps/host/package.json` and the crate `hn-desktop` (a test checks it); tag is `vMAJOR.MINOR.PATCH` (prereleases `-rc.N`)
- [ ] Signing prerequisites in place (`procurement.md`); updater key reachable (`signing-keys.md`)

## Cut a release

1. Create the tag from `main`: `git tag -s vX.Y.Z -m "vX.Y.Z" && git push origin vX.Y.Z` (tag ruleset: owner only).
2. `release.yml` builds the bundle for each target that has one, starts it from its archive, and attests its provenance (`actions/attest`). The tag must name the version in `apps/host/package.json`.
3. P2+: `sign-macos` (codesign with hardened runtime, `notarytool submit --wait`, staple) and `sign-windows` run under `environment: release`, which needs your approval and gates every signing secret.
4. Verify on a clean machine per OS: install, first run, self-test, update from N-1.
5. The workflow creates a **draft** GitHub Release. Review notes, then publish by hand. Publishing is never automated.
6. Sign the installers for the updater with their version ([how](signing-keys.md#switch-the-updater-on)). Staged rollout of the updater manifest: start with a small cohort, watch `slos.md` signals, widen. Freeze the rollout if failures exceed 2%.
7. Record the release in `docs/plan/STATUS.md`.

## Verify an artifact (anyone)

```sh
gh attestation verify homenode-<version>-<target>-unsigned.tar.gz --repo pasannissanka/personal-agent \
  --signer-workflow pasannissanka/personal-agent/.github/workflows/release.yml \
  --source-ref refs/tags/v<version>
```

For a dry run the last line is `--source-ref refs/heads/main`. Never leave it out: whoever can push a branch can change the workflow there and have any file attested. Only the maintainer can create a `v*` tag (ruleset `release-tags`), and `main` takes only merged pull requests.

This says that the file came out of `release.yml` in this repository, from that tag or branch. It does not say that the file is signed, tested or meant for users. The updater verifies the minisign signature itself (C-22, `requireSignedVersion`, Tauri updater >= 2.12.0).

## Dry run

In GitHub: Actions, `release`, "Run workflow". Or `gh workflow run release.yml --ref main`. It needs no repository secret and takes about 6 minutes. Run it after any change to build tooling, `bun` or Rust pins, and at the end of a phase. Actions, Rust, Bun, pnpm, OR-Tools and all libraries are pinned; Node (24.x), mise and the images of the runners are not, so a second build of a commit may differ.

- **On `main`** it builds, starts each bundle from its archive, attests it and verifies the attestation. An attestation goes into the public log of Sigstore, with the repository and the commit, and cannot be taken back.
- **On another branch** it only builds and starts the bundles. Use this to try a change to the build before it is merged.

The archives are artifacts of the run (`unsigned-<target>`), which GitHub deletes after a while. Each holds one folder, named after the version, as [hostd on Linux](linux-service.md) and [hostd on Windows](windows-service.md) install it.

## Secrets (names only; values live in the `release` environment)

`APPLE_*` (Developer ID cert, App Store Connect API key for notarytool), `WINDOWS_SIGN_*`, `TAURI_SIGNING_PRIVATE_KEY` (+ password), `CLOUDFLARE_API_TOKEN` (scoped per Worker), `EXPO_TOKEN`. None are set in v1 bootstrap. Never echo them; logs are C-21 territory.
