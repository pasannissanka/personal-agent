# Nightly triage

Owner: WS11/WS10. Workflow: `.github/workflows/nightly.yml` (planned for 02:00 Asia/Colombo; GitHub often starts it hours later). A GitHub notification is the alerting system; there is no pager.

When a run on `main` is not green, the `report` job opens or updates ONE issue labelled `nightly-failure`. That includes a job that was cancelled, because it got no machine or ran out of time. A run on another branch, started by hand, tries a change and reports nothing. A red nightly is never merge-blocking, but it blocks a release (`release.md`).

## Daily (5 minutes)

1. Open the `nightly-failure` issue, follow the run link.
2. Classify each red job:

| Class                                     | Signal                                                                            | Action                                                                                                                                                                                                                                                                     |
| ----------------------------------------- | --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Target-specific build/sandbox failure     | one matrix leg red (e.g. macOS jail profile)                                      | Reproduce on that OS; fix or open `type:bug` + `area:jail`; if it threatens an ADR-0003 target, flag `status:needs-decision`                                                                                                                                               |
| Tier 2 target (`aarch64-pc-windows-msvc`) | red only there; the run stays green                                               | Nothing. It is not a v1 target ([OQ-09](../plan/open-questions.md)). Known: the self-test cannot load SQLite, which is built for x64 there                                                                                                                                 |
| Flaky test                                | passes on rerun, no code change                                                   | Rerun once. Second flake in 7 days: quarantine with `// biome-ignore ... : #issue` and a fix issue (no silent skips)                                                                                                                                                       |
| Dependency or toolchain drift             | install/resolve error, new advisory                                               | Renovate PR or pin; check `minimumReleaseAge` first; security advisories get `risk:security`                                                                                                                                                                               |
| Eval replay regression                    | `pnpm eval:replay` diff in the job `slow`; the run stays green and opens no issue | Treat as a prompt/model-routing change (C-27); do not re-record to make it green                                                                                                                                                                                           |
| Runner/infra outage                       | a job ended as cancelled, "not acquired by Runner"; GitHub status page            | Rerun the failed jobs, or wait for the next night                                                                                                                                                                                                                          |
| Install test failure                      | `installed` red on one system, `installers` green there                           | Look for the first test that failed: later ones build on it. The installers are attached to the run for 3 days: try the same file on a machine of your own. The log holds what hostd said, and the texts of the app's window. A red `installers` takes `installed` with it |
| Slow machine                              | tests that take milliseconds elsewhere pass 5 s, several in a row                 | Compare with the last green run. Rerun once; if it comes back, find what is slow (on Windows it was drive `C:`)                                                                                                                                                            |

3. Comment the classification on the issue. Close it only when the next nightly is green.

## Escalation

Same leg red 3 nights running, or any red on a sandbox/egress test: stop feature merges in that area until fixed (`status:blocked` on affected tasks).

## Weekly

Skim closed `nightly-failure` issues for repeat causes; turn repeats into a test, a pin, or a doc fix (automate the third time).
