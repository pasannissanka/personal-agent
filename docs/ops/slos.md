# SLOs

Owner: WS10. The only SLOs that exist in v1 are the ones below. Add one only when someone will watch it (ADR-0031 spirit: instrument what matters).

| SLI                                   | Objective                                                | Measured by                                                           | Action on breach                    |
| ------------------------------------- | -------------------------------------------------------- | --------------------------------------------------------------------- | ----------------------------------- |
| Update failure rate per staged cohort | <= 2%                                                    | updater self-test result counts (opt-in, no user content; C-20, C-26) | Freeze rollout; see `rollback.md`   |
| Post-update self-test                 | Commits, or rolls back to N-1 with 100% snapshot restore | local self-test + nightly restore test                                | Release blocker if restore is lossy |
| Relay availability                    | Target set in P3 (WS09)                                  | Cloudflare analytics, synthetic probe                                 | Decide in P3; recorded here         |
| Nightly health                        | Green on 6 targets (tier 2 informational)                | `nightly.yml`                                                         | `nightly-triage.md`                 |
| CI time to green on a typical PR      | Watch only; set a target after P1 data exists            | Actions run duration                                                  | Optimize caching/affected graph     |

## Not tracked in v1

No product telemetry or trace export (C-20). Logs are structured JSON with `run_id`/`session_id` correlation and never contain user content (C-26); the egress audit log is the only network record. Error reporting (Sentry OSS plan, P6) must use a `beforeSend` that strips all text.
