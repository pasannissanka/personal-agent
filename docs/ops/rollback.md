# Rollback runbook

Owner: WS10. Principle: every deploy is reversible, every migration is backward-compatible with N-1 (zero-downtime by default).

## Decision table

| Symptom                                | First action                                                                                                            | Then                                                              |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Staged rollout failure rate above 2%   | Freeze the updater manifest at the current cohort                                                                       | Pull the version from the manifest; keep N-1 as latest            |
| Post-update self-test fails on a node  | Node [goes back by itself](#a-node-that-goes-back-by-itself) to N-1 with the pre-update snapshot (must be 100% restore) | Collect the structured log (no user content, C-26); open an issue |
| Bad release already widely installed   | Publish N+1 hotfix signed with the same updater key; never reuse a version number                                       | Postmortem within the week                                        |
| Relay (`apps/relay`) bad deploy        | `wrangler rollback` to the previous Worker version                                                                      | Relay is blind (C-23); no data repair needed                      |
| Spec/migration regression              | Revert the spec PR; upcasters stay, N-1 reads still work                                                                | Re-run `pnpm specs:check` on the revert                           |
| Prompt/model-routing regression (C-27) | Revert the `packs/core` version bump; cassettes pin behavior                                                            | Re-record only with an approved bump                              |

## A node that goes back by itself

The starter runs the newest version, and the one before it when the newest does not work ([ADR-0054](../adr/README.md#adr-0054)). It leaves a version once and does not try it again. This needs neither the tray nor anybody at the machine:

- at once, when the update of the database failed (`store.rolled_back`), or when the new version fails the check of its files and libraries before its first start (`starter.check_failed`);
- after three starts in which the new version did not come to serve. The code is the one that hostd ended with, or `starter.no_answer`.

A stop by the user, a wrong setting, a locked keyring and a second hostd on the same data do not count. A version that has served once is good, and the starter never leaves it again.

`hn status` and the first line of the tray menu name the version that failed and its code. A newer version gets its own chance. To try the failed one again, stop hostd, delete its line in `version-marks` in the data directory, and start hostd.

What it does not cover:

- With no older version installed, there is nothing to go back to.
- A new version that has updated the database and then cannot serve leaves a database that the version before it refuses (`store.schema_newer`). So the new one gets one more start each time that happens. When it goes on failing, only a newer version helps.
- A hostd that hangs without ending is not started again, so it is not counted before somebody restarts it.
- When the version before does not start either, it stops after the usual restarts. Its code is in the journal on Linux and in `hostd.log` on Windows.

Every night a test builds the next version with an update of the database that fails, installs it over this one on Linux and Windows, and checks that this one runs again with its data (P2-GATE-02, `rollback` in `nightly.yml`).

## Procedure: updater rollback

1. Edit the manifest source so `latest` points to N-1 (keep the bad version listed as yanked).
2. Publish the manifest. Nodes on N-1 stay; nodes on N see N-1 is lower, so use the explicit downgrade path: ship N+1 = N-1 code with a higher number. Never rely on a client-side downgrade. That build must keep N's migration list: the store refuses a database with migrations it does not know (`store.schema_newer`).
3. Confirm one clean-machine update from N and from N-1.

## Procedure: snapshot restore

hostd copies the database before migrating it, and puts the copy back by itself when the update fails or was cut off ([ADR-0048](../adr/README.md#adr-0048)). Tests stop it at each step (`upgrade.bun.test.ts`). A restore that is not 100% faithful is a release blocker.

| Error                   | State of the database                                             | What to do                                                                                                                                                                               |
| ----------------------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `store.snapshot_failed` | Not updated, or the message says that the old one is not back yet | Free some disk space or stop the program that has the database open, then start hostd again. After three starts the version has failed: [try it again](#a-node-that-goes-back-by-itself) |
| `store.rolled_back`     | As before the update                                              | Nothing: the starter runs the version before. From a checkout, run the hostd version that the message names                                                                              |

A start that fails with another `store.` error while `node.db.snapshot` exists has not lost anything: the old database is in that file. First free disk space and start again. If that does not help, keep the whole data directory and open an issue.

Never delete, move or copy back `node.db.snapshot` or `node.db.restore` by hand: hostd needs them to decide.

## After any rollback

Open a postmortem issue (`type:bug`, `risk:security` if relevant): timeline, detection gap, the missing test or alert, follow-up tasks. Add the test before closing.
