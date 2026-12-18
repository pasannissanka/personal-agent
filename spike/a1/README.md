# P0-SPK-a1: SQLCipher + sqlite-vec + FTS5 in a compiled Bun binary

Throwaway spike for WS02-P0-01 ([ADR-0003](../../docs/adr/0003-host-typescript-on-bun.md)). Branch
`spike/w1-host-runtime`, never merged.

## What it does

`spike.ts` is compiled with `bun build --compile`. The binary embeds one shared library,
`dist/hnsqlite.native`, which is [SQLite3 Multiple Ciphers](https://github.com/utelle/SQLite3MultipleCiphers)
2.8.0 (SQLite 3.54.1) with FTS5 and [sqlite-vec](https://github.com/asg017/sqlite-vec) 0.1.9 compiled in. sqlite-vec
is registered on every connection through `SQLITE_EXTRA_INIT`. At startup the binary extracts the library to a temp
directory and drives it through `bun:ffi`. It then:

1. opens a database in SQLCipher v4 mode (`pragma cipher='sqlcipher'; pragma legacy=4`), with the key from `HN_SPIKE_KEY`
2. creates a table, an FTS5 index and a `vec0` table (384-dim float32)
3. inserts 10k rows into all three in one transaction
4. checks that the file has no plaintext SQLite header and that a wrong key fails with `SQLITE_NOTADB`
5. reads the 10k rows back, runs an FTS5 `MATCH` and a KNN query (the nearest neighbour of a stored vector is itself, at distance 0)

`--r1` also probes built-in `bun:sqlite` in child processes: its default SQLite, whether `loadExtension` is
enabled, and whether `Database.setCustomSQLite` is honoured. `HN_SPIKE_KEEP_DB=<path>` keeps a copy of the DB so CI can
open it with Zetetic's `sqlcipher` CLI.

## Why FFI and not bun:sqlite

`Database.setCustomSQLite` is ignored on Windows: it raises no error, and Bun keeps its statically linked SQLite
3.53.4. Bun's docs scope it to macOS, and Linux builds also link SQLite statically. So `bun:sqlite` cannot load SQLCipher
on Windows or Linux, and the host has to bind its own SQLite through `bun:ffi` on every target. This widens risk R1,
which named only macOS.

## Run it

```sh
./fetch-vendor.sh          # needs gh; or put the two release assets in vendor/ and unpack them
./build.sh                 # gcc/clang; on Windows with MSVC: build-msvc.cmd x64|arm64
bun build --compile spike.ts --outfile dist/spike-a1
HN_SPIKE_KEY=any-test-key ./dist/spike-a1 --r1
```

CI: `.github/workflows/spike-a1.yml` runs the six targets on push to this branch, with a step summary and a
`result.json` artifact per target.

## Results

| Target                 | Result | 10k insert | read 10k | FTS5 | KNN   | Evidence                                          |
| ---------------------- | ------ | ---------- | -------- | ---- | ----- | ------------------------------------------------- |
| x86_64-pc-windows-msvc | pass   | 253 ms     | 5 ms     | 1 ms | 74 ms | local, compiled binary; `evidence-win32-x64.json` |
| other five targets     | —      |            |          |      |       | pending the first CI run                          |

Local machine: Windows 11 x64, Bun 1.4.4, library built with MinGW gcc 13.2 and also with MSVC (both pass).
