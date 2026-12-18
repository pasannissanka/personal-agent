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

CI run (all six pass): https://github.com/pasannissanka/personal-agent/actions/runs/50223333162 (Bun 1.4.4, compiled
binary run from `$RUNNER_TEMP`, outside the checkout). Every target passes all nine steps, including wrong key fails closed.

| Target                           | Result | 10k insert | read 10k | FTS5   | KNN   | bun:sqlite default | setCustomSQLite honoured |
| -------------------------------- | ------ | ---------- | -------- | ------ | ----- | ------------------ | ------------------------ |
| aarch64-apple-darwin             | pass   | 174 ms     | 4 ms     | 0.4 ms | 56 ms | 3.43.2, no ext.    | yes                      |
| x86_64-apple-darwin              | pass   | 568 ms     | 11 ms    | 0.9 ms | 77 ms | 3.43.2, no ext.    | yes                      |
| x86_64-pc-windows-msvc           | pass   | 418 ms     | 7 ms     | 0.8 ms | 80 ms | 3.53.4             | no (silently ignored)    |
| aarch64-pc-windows-msvc (tier 2) | pass   | 344 ms     | 6 ms     | 0.8 ms | 64 ms | 3.53.4             | no (silently ignored)    |
| x86_64-unknown-linux-gnu         | pass   | 307 ms     | 5 ms     | 0.4 ms | 54 ms | 3.53.4             | no (silently ignored)    |
| aarch64-unknown-linux-gnu        | pass   | 334 ms     | 5 ms     | 0.5 ms | 48 ms | 3.53.4             | no (silently ignored)    |

- **R1 (macOS):** yes, the system SQLite blocks extension loading. Bun's default `bun:sqlite` on macOS is Apple's
  SQLite 3.43.2, and `loadExtension` fails with "This build of sqlite3 does not support dynamic extension loading".
- **R1 is wider than macOS:** on Windows and Linux, `bun:sqlite` has extension loading enabled but keeps its bundled
  SQLite 3.53.4 (no cipher) and ignores `setCustomSQLite`. The host therefore binds its own SQLite through `bun:ffi`
  on every target, which is what this spike does.
- **SQLCipher format:** on both Linux targets, Zetetic's `sqlcipher` CLI (Ubuntu package) opens the file written by
  sqlite3mc in SQLCipher v4 mode with the same key and reads all 10,000 rows.
- Locally (Windows 11 x64, MinGW gcc 13.2 and MSVC builds): pass, 253 ms insert, `evidence-win32-x64.json`.

## P0-SPK-a3: RSS (WS02-P0-02)

`result.rssMB` samples `process.memoryUsage().rss` after a forced GC at each phase. CI run:
https://github.com/pasannissanka/personal-agent/actions/runs/50224297899. Budget (proposed in ADR-0003, not yet frozen on
`main`): hostd ≤150 MB.

| Target                    | idle start | after load | after 10k insert | after queries | idle after 10k |
| ------------------------- | ---------- | ---------- | ---------------- | ------------- | -------------- |
| aarch64-unknown-linux-gnu | 21.0       | 28.5       | 41.4             | 41.2          | 40.6           |
| x86_64-unknown-linux-gnu  | 24.2       | 31.7       | 44.8             | 44.7          | 43.8           |
| x86_64-pc-windows-msvc    | 18.2       | 22.5       | 34.3             | 39.6          | 32.2           |
| aarch64-pc-windows-msvc   | 19.0       | 23.3       | 38.0             | 36.2          | 32.5           |

- macOS reported 3.4 to 15.3 MB, implausibly low for a JS runtime, so those numbers are left out as untrusted.
- The acceptance needs a Raspberry Pi 4 (4 GB). The GitHub `ubuntu-24.04-arm` runner is a stand-in, not a Pi:
  same architecture and libc, different CPU and memory. Pi measurement pending.
- This measures the hostd-shaped workload only. The agentd budget (≤250 MB) needs the agent SDK from spike b.
