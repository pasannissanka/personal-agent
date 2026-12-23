---

id: ADR-0037
title: Keep one node key in the OS keychain and encrypt vault secrets in the database with it
status: Proposed
date: 2026-12-23
deciders: [maintainer]
source: WS02-P1-04
supersedes: []
constraints: [C-01, C-21]
tags: [vault, security]
decision: The OS keychain holds one random node key per database; the database key and the vault key are derived from it, and secrets are stored encrypted in the database. A headless node gets the key from an operator credential or, only on request, a 0600 key file.
---

# ADR-0037: Keep one node key in the OS keychain and encrypt vault secrets in the database with it

## Context

`hostd` needs a key for its encrypted store and a place for provider and connector tokens. Spike P0-SPK-a2 showed that `Bun.secrets` works with the macOS Keychain, Windows Credential Manager and libsecret, and that a headless container has no keychain at all. Windows Credential Manager accepts at most 2,560 bytes per value (measured on Windows 11 with Bun 1.4.4), and OAuth tokens can be longer. A key that is lost or replaced makes the whole database unreadable.

## Decision

- **One node key.** 32 random bytes per database, stored with `Bun.secrets` as service `Home Node` under a random name. On Windows the entry stays on this computer and does not roam. Only `src/vault` touches the keychain.
- **The key file `<database>.key`** (mode 0600) sits next to the database and names the keychain entry. It is created complete or not at all and never replaced, so two processes that start at once end up with the same key. The host never deletes a keychain entry: one left over from such a race or a crash opens nothing, while deleting the wrong one would lose the database.
- **Derived keys.** HKDF-SHA256 gives a database key and a separate vault key.
- **Secrets in the database.** The `vault` table holds each secret under its reference (`notion/oauth`), sealed with AES-256-GCM and a random nonce. The reference is authenticated, so a sealed value cannot be moved to another one. Secrets never enter the event log, which cannot forget them.
- **Headless Linux.** An operator's file comes first: `$CREDENTIALS_DIRECTORY/hn-node-key` from systemd, then `/run/secrets/hn-node-key` from Docker. It holds 64 lowercase hex characters and must not be open to other users (mode 0440 or 0400; Docker's default of 0444 is refused). Without one, an operator can ask for the key itself to be kept in the key file. That never happens on its own: a keychain that fails is an error. On Windows, where file modes do not apply, the access rules of the data directory protect that file.
- **Creating the key.** Only when there is no key and no database. A database without a key is an error, because a new key would hide the loss.

## Options considered

| Option                                           | Pros                                                                        | Cons                                                                                                             | Why not                                                |
| ------------------------------------------------ | --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| One key in the keychain, secrets sealed (chosen) | No size limit; one thing to provide on a headless node; one place to delete | Losing the key loses everything                                                                                  | —                                                      |
| Every secret in the keychain                     | The OS guards each one                                                      | 2,560 bytes on Windows; a headless node would need a plaintext file per token, and an operator file is read-only | Fails for long tokens and for headless nodes           |
| Secrets in the database without a second seal    | Less code                                                                   | Any query, dump or backup of the database shows tokens                                                           | One mistake elsewhere in `hostd` would expose them     |
| A passphrase at start                            | Nothing on disk                                                             | A service cannot start unattended                                                                                | [ADR-0020](0020-node-runs-as-os-service.md) needs that |
| Fall back to a key file when the keychain fails  | Starts without any setup                                                    | A desktop whose keyring is locked at boot would keep a plaintext key for good                                    | A weaker place has to be a choice                      |
| One fixed keychain entry per user                | No key file on a desktop                                                    | Two first starts can each write a key, and the database is lost with the one that is overwritten                 | Needs a lock that also survives a crash                |

## Consequences

- **Easier:** a backup of the database carries no readable token without the node key, so a key file that holds the key must not go into the same backup; a container needs one Docker secret.
- **Harder:** the host has to run as the user account that owns the keychain entry. Moving or restoring a node needs the database, its key file and the keychain entry.
- **Limits:** the data directory needs a file system with hard links (not exFAT); without them a new node refuses to start. The keychain does not stop another program of the same user on Windows and most Linux desktops; hn-jail does that for our own children. A key kept in the key file protects against a copied database, not against someone who can read the data directory. The keys stay in `hostd`'s memory while it runs, and `Redacted<T>` stops accidental output, not code that calls `reveal()`.
- **Follow-up:** the 12-word recovery code for backups has to wrap this key. Tool dispatch tests that no result carries a revealed secret (WS02-P1-09), and the sandbox keeps the key files from children (WS03-P1-04). `hostd` warns at every start when the key is in a file (WS02-P1-12).

## Revisit when

The recovery code is designed, a node key must be rotated, or the host runs under a service account with no keychain on Windows or macOS.

## Links

[01-trust-zones-and-processes](../architecture/01-trust-zones-and-processes.md) · [ADR-0003](0003-host-typescript-on-bun.md) · [ADR-0033](0033-sqlite3mc-through-bun-ffi.md)
