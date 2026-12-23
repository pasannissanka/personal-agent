---

id: ADR-0033
title: Build SQLite with SQLite3 Multiple Ciphers and bind it through bun:ffi
status: Accepted
date: 2026-12-22
deciders: [maintainer]
source: WS02-P1-02; spike a1 (WS02-P0-01)
supersedes: []
constraints: [C-01, C-05, C-21, C-25]
tags: [storage, host, supply-chain]
decision: One pinned SQLite library (SQLCipher v4 format, FTS5, sqlite-vec), built from source, embedded in hostd and bound with bun:ffi.
---

# ADR-0033: Build SQLite with SQLite3 Multiple Ciphers and bind it through bun:ffi

## Context

[ADR-0013](0013-memory-and-retrieval-store.md) needs SQLCipher encryption, FTS5 and sqlite-vec in one database. Spike a1 found that `bun:sqlite` cannot provide it: on Windows and Linux Bun keeps its own SQLite and silently ignores `setCustomSQLite`, and on macOS the system SQLite blocks extensions. A silently ignored setting would mean an unencrypted database.

## Decision

`hostd` ships one SQLite library that we compile from pinned source, embed in the compiled binary and bind through `bun:ffi`.

- **Source:** SQLite3 Multiple Ciphers 2.8.0 (SQLite 3.54.1, MIT) in SQLCipher v4 mode, and sqlite-vec 0.1.9 (MIT or Apache-2.0). The spike's files open in Zetetic's `sqlcipher`.
- **Supply:** `apps/host/src/store/native/build.sh` downloads both release archives and refuses them unless their SHA-256 matches the committed value. The library is never committed.
- **Key:** 32 random bytes from the platform port, passed through `sqlite3_key` as a raw key. It never appears in SQL text.
- **Fail closed:** the store refuses to open unless the library reports the SQLCipher cipher. A wrong key is an error, never a new database. An authorizer in the library refuses `ATTACH`, `VACUUM INTO` and every key pragma, so later SQL cannot write plaintext or change the key.
- **Surface:** only `apps/host/src/store` may import `bun:ffi` (`C-01-host-sqlite-only-in-store`). Run-time extension loading is compiled out.

## Options considered

| Option                                    | Pros                                           | Cons                                                                             | Why not                                |
| ----------------------------------------- | ---------------------------------------------- | -------------------------------------------------------------------------------- | -------------------------------------- |
| Own build, downloaded and hashed (chosen) | Same library on every target; small repo       | Needs a C compiler; first build needs network; we own a small binding            | —                                      |
| Own build, source committed               | Builds offline; no reliance on GitHub releases | About 15 MB per version in public history; 13 false positives in the secret scan | Repo size                              |
| `bun:sqlite` with `setCustomSQLite`       | No binding to write                            | Works on macOS only; elsewhere the database is silently unencrypted              | Fails open                             |
| npm native addon                          | Maintained binding                             | Install scripts (C-25) and a new host dependency (C-05); sqlite-vec still apart  | Larger trusted dependency surface      |
| Rust sidecar holding the database         | Memory-safe binding                            | One more process and protocol inside the trusted zone                            | Kept for ADR-0003's Rust-host fallback |

## Consequences

- **Easier:** encryption, vectors and keyword search behave the same on every target, in tests and in the release.
- **Harder:** the binding handles raw pointers; a mistake there can crash `hostd`. It stays small and is tested against the real library.
- **Harder:** the P2 snapshot cannot use `VACUUM INTO`; it needs SQLite's backup API or a copied file.
- **Debt accepted:** `bun:ffi` is marked experimental by Bun. On Windows the extracted library stays in the temp directory after exit, because a loaded DLL cannot be deleted.
- **Follow-up:** WS02-P1-04 implements the key port. WS10 builds the library for the other release targets, signs it on macOS and adds both licences to NOTICE (OQ-01). Renovate does not watch these versions: check upstream security releases by hand until it does.

## Revisit when

Bun supports a custom SQLite on every target, `bun:ffi` changes incompatibly, or either upstream stops releasing.

## Links

[ADR-0003](0003-host-typescript-on-bun.md) · [ADR-0013](0013-memory-and-retrieval-store.md) · [06-data-model](../architecture/06-data-model.md) · [C-01](../../CONSTRAINTS.md#c-01)
