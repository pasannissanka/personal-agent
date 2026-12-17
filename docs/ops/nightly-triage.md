# Nightly triage

Owner: WS11/WS10. Workflow: `.github/workflows/nightly.yml` (02:00 Asia/Colombo). A GitHub notification is the alerting system; there is no pager.

On failure the `report` job opens or updates ONE issue labelled `nightly-failure`. A red nightly is never merge-blocking, but it blocks a release (`release.md`).

## Daily (5 minutes)

1. Open the `nightly-failure` issue, follow the run link.
2. Classify each red job:

| Class                                     | Signal                                       | Action                                                                                                                       |
| ----------------------------------------- | -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Target-specific build/sandbox failure     | one matrix leg red (e.g. macOS jail profile) | Reproduce on that OS; fix or open `type:bug` + `area:jail`; if it threatens an ADR-0003 target, flag `status:needs-decision` |
| Tier 2 target (`aarch64-pc-windows-msvc`) | red only there                               | Track; failure defers the target to v1.0.x (not a no-go)                                                                     |
| Flaky test                                | passes on rerun, no code change              | Rerun once. Second flake in 7 days: quarantine with `// biome-ignore ... : #issue` and a fix issue (no silent skips)         |
| Dependency or toolchain drift             | install/resolve error, new advisory          | Renovate PR or pin; check `minimumReleaseAge` first; security advisories get `risk:security`                                 |
| Eval replay regression                    | `pnpm eval:replay` diff                      | Treat as a prompt/model-routing change (C-27); do not re-record to make it green                                             |
| Runner/infra outage                       | GitHub status page                           | Rerun next day; no issue churn                                                                                               |

3. Comment the classification on the issue. Close it only when the next nightly is green.

## Escalation

Same leg red 3 nights running, or any red on a sandbox/egress test: stop feature merges in that area until fixed (`status:blocked` on affected tasks).

## Weekly

Skim closed `nightly-failure` issues for repeat causes; turn repeats into a test, a pin, or a doc fix (automate the third time).
