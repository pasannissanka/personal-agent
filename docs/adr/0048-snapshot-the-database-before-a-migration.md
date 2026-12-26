---
id: ADR-0048
title: Go back to a copy of the database when an update of it fails
status: Proposed
date: 2026-12-26
deciders: [maintainer]
source: WS02-P2-04
supersedes: []
constraints: [C-01, C-17, C-21, C-26]
tags: [storage, host, updates]
decision: hostd copies the encrypted database file before it migrates it. The copy is an undo record. It is put back at the next start unless the database itself says that the new version passed its self-test.
---

# ADR-0048: Go back to a copy of the database when an update of it fails

## Context

[ADR-0024](0024-signed-releases-and-updates.md) wants a start after an update to go: snapshot, migrate, self-test, then commit or roll back. Migrations run in one transaction, so one that fails changes nothing. One that succeeds cannot be undone, and the previous version refuses the result (`store.schema_newer`). A new version that cannot work with the migrated data would leave the user without a node. [ADR-0033](0033-sqlite3mc-through-bun-ffi.md) rules out `VACUUM INTO` and leaves SQLite's backup API or a copied file.

## Decision

`openStore` does all of this, so no caller can skip it. It happens only when a database that holds migrations has new ones to apply.

1. **Snapshot.** If nothing has marked the current schema good yet, because an older build wrote the database, mark it first, without a version. Otherwise a leftover snapshot could replace what an older build wrote after it. Close the database, so that everything is in the one file. Copy that file to `node.db.snapshot.tmp`, sync it, and rename it to `node.db.snapshot`. On any error, such as a full disk, hostd does not migrate and stops with `store.snapshot_failed`.
2. **Migrate** in one transaction, as before.
3. **Self-test.** Encryption, keyword search and vectors work in this build (on a throwaway database). The migrated database passes SQLite's integrity and foreign key checks.
4. **Mark good.** Write the schema version and hostd's version to the table `schema_good`, in the database itself. This is the commit point.
5. **Remove the snapshot**, only after the mark is written.

**After a failure in 2, 3 or 4** hostd puts the snapshot back and stops with `store.rolled_back`. The message names the hostd version that last marked the old schema good, which is the one that must run.

**At every start**, a snapshot that is still there means that a start was cut off. If the database marks its own schema version good, the migration was finished or never happened, and hostd removes the snapshot. Otherwise it puts the snapshot back and starts again from step 1.

**Putting back** first renames the snapshot to `node.db.restore`. From then on the restore is always finished, also at the next start. Then hostd deletes the write-ahead log of the migrated database, because SQLite could replay it into the old file, and renames the copy to `node.db`. A rename needs no free space. If one of these steps fails, hostd stops with `store.snapshot_failed`, and the next start goes on.

The copy is the same encrypted bytes, under the same key, readable only by the user. The key is never used to make it (C-01, C-21).

## Options considered

| Option                                | Pros                                                | Cons                                                                    | Why not                                          |
| ------------------------------------- | --------------------------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------ |
| Copy the closed file (chosen)         | Same bytes back; no new native calls                | The database is closed while it is copied                               | —                                                |
| SQLite's backup API                   | Works on an open database                           | A second keyed connection and three more native calls                   | hostd starts alone, so nothing needs the opening |
| Write `down` migrations               | No copy                                             | They would drop tables and columns, which C-17 forbids                  | Can lose data                                    |
| Removing the snapshot is the mark     | No table                                            | If a power cut undoes the removal, the next start would drop newer data | Can lose data                                    |
| Keep the last snapshot after the mark | A problem found later could still be undone with it | It drops all that came after, and keeps a second copy of personal data  | The nightly backup is for that                   |

## Consequences

- **Easier:** a bad update costs a restart with the previous version, not the data. The updater of step A3 only has to swap the program files and read the error.
- **Harder:** an update needs free space for one more copy of the database, and a start with a migration takes longer.
- **Debt accepted:** only failures up to the mark are rolled back. If hostd fails later in its start, the database stays migrated and the previous version refuses it. The new version tries again at each start, so a service manager must limit restarts. Damage that was there before the update stops the update too. The databases of builds before this one name no version, and until releases have version numbers every build is called 0.0.0. If the migrated database cannot even be opened at the next start, hostd stops and changes nothing, because it cannot read the mark. Windows gives no way to sync a directory, so there we rely on the order in which NTFS records renames.
- **Follow-up:** WS10 swaps the program files and tests a real update from N-1 on each system (step A3).

## Revisit when

The database becomes so large that copying it delays a start by minutes, or something else than hostd has it open during an update.

## Links

[06-data-model](../architecture/06-data-model.md) · [13-deployment](../architecture/13-deployment.md) · [rollback runbook](../ops/rollback.md) · [ADR-0024](0024-signed-releases-and-updates.md) · [ADR-0033](0033-sqlite3mc-through-bun-ffi.md)
