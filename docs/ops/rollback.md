# Rollback runbook

Owner: WS10. Principle: every deploy is reversible, every migration is backward-compatible with N-1 (zero-downtime by default).

## Decision table

| Symptom                                | First action                                                                              | Then                                                              |
| -------------------------------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Staged rollout failure rate above 2%   | Freeze the updater manifest at the current cohort                                         | Pull the version from the manifest; keep N-1 as latest            |
| Post-update self-test fails on a node  | Node rolls itself back to N-1 and restores the pre-update snapshot (must be 100% restore) | Collect the structured log (no user content, C-26); open an issue |
| Bad release already widely installed   | Publish N+1 hotfix signed with the same updater key; never reuse a version number         | Postmortem within the week                                        |
| Relay (`apps/relay`) bad deploy        | `wrangler rollback` to the previous Worker version                                        | Relay is blind (C-23); no data repair needed                      |
| Spec/migration regression              | Revert the spec PR; upcasters stay, N-1 reads still work                                  | Re-run `pnpm specs:check` on the revert                           |
| Prompt/model-routing regression (C-27) | Revert the `packs/core` version bump; cassettes pin behavior                              | Re-record only with an approved bump                              |

## Procedure: updater rollback

1. Edit the manifest source so `latest` points to N-1 (keep the bad version listed as yanked).
2. Publish the manifest. Nodes on N-1 stay; nodes on N see N-1 is lower, so use the explicit downgrade path: ship N+1 = N-1 code with a higher number. Never rely on a client-side downgrade. That build must keep N's migration list: the store refuses a database with migrations it does not know (`store.schema_newer`).
3. Confirm one clean-machine update from N and from N-1.

## Procedure: snapshot restore

Update flow takes a snapshot before migrating. Restore is part of the self-test and is tested in CI nightly (WS10/WS11). A restore that is not 100% faithful is a release blocker.

## After any rollback

Open a postmortem issue (`type:bug`, `risk:security` if relevant): timeline, detection gap, the missing test or alert, follow-up tasks. Add the test before closing.
