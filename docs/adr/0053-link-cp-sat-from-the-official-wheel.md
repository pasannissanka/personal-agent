---
id: ADR-0053
title: Link CP-SAT from the official OR-Tools wheel through its C interface
status: Proposed
date: 2026-12-26
deciders: [maintainer]
source: WS05-P2-02
supersedes: []
constraints: [C-08, C-18, C-25, C-26]
tags: [engines, rust, supply-chain]
decision: engined calls the C interface of a pinned OR-Tools, taken from Google's Python wheel by hash and installed under /usr/lib, where the jail already lets it read. One thread and a limit in steps keep its answers the same.
---

# ADR-0053: Link CP-SAT from the official OR-Tools wheel through its C interface

## Context

[ADR-0021](0021-engines-decide-llms-explain.md) wants CP-SAT in `engined`, and [ADR-0004](0004-minimal-rust-surface.md) names the crate `cp_sat` for it. OR-Tools is C++ and has no package for Rust. The jail profile of engined lets it read its own file and `/usr/lib`, and widening a profile needs an ADR (C-08). The same request must always give the same bytes (P4-GATE-02).

## Decision

engined calls OR-Tools through its own C interface (`ortools/sat/c_api`), behind the feature `cpsat`.

- **Source:** the shared libraries in Google's Python wheel of OR-Tools 9.15, for x64 and arm64 Linux. `crates/engined/install-ortools.sh` checks the SHA-256 and puts them in `/usr/lib/homenode/ortools-<version>`, owned by root. No profile changes.
- **Binding:** one `unsafe` module, `ffi.rs`, with one foreign function besides `free`, and the few protobuf messages written out with `prost`. No C++ compiler, no `protoc`.
- **Same bytes:** one thread, the seed of the request, and a limit in the solver's own steps, never in seconds. The solver starts from the plan of the skeleton and never gives a worse one.
- **Conflict:** when a required task finds no place, engined looks for the smallest list with QuickXplain, under a limit of its own.
- The skeleton stays the default build.

## Options considered

| Option                         | Pros                                                         | Cons                                                                    | Why not                                    |
| ------------------------------ | ------------------------------------------------------------ | ----------------------------------------------------------------------- | ------------------------------------------ |
| Wheel and C interface (chosen) | 30 MB, official, both processors, old glibc, little `unsafe` | About 110 shared libraries; root to install                             | —                                          |
| Crate `cp_sat`                 | A ready builder for models                                   | Compiles C++ against OR-Tools' headers, links protobuf, old `prost` 0.8 | More code to trust for the same call       |
| Google's C++ archive           | Has the headers                                              | 57 MB, one archive per distribution                                     | The headers are not needed                 |
| Static build from source       | One file, nothing to install                                 | A long C++ build and a dozen more sources to pin                        | Not needed to use CP-SAT; may suit release |

## Consequences

- **Easier:** CI and a developer's machine get CP-SAT with one script. A plan can be proved the best, and a conflict has names.
- **Harder:** a new OR-Tools version changes the script, `build.rs` and maybe the plans. The numbers in `ffi.rs` must be compared with its `.proto` files.
- **Accepted:** steps are not seconds. Up to 30 tasks took 0.1 to 2.5 s, and the slowest request of the largest size 13 s; a conflict has a limit of the same size. hostd's own limit must stay well above that: 60 s is the advice for WS02-P4-05.
- **Accepted:** cargo-deny does not see the libraries inside the wheel, neither for security advisories nor for licences. Some of them, such as Cbc and Clp, are under the EPL, which `deny.toml` does not allow for crates. WS10-P2 must settle both before a build with them is given to users.
- **Follow-up:** Linux only. The release (WS10-P2) decides how the libraries reach a user's machine, and the macOS and Windows builds come with their jails. The architecture docs still name the crate `cp_sat`.

## Revisit when

A user must install without root, or macOS or Windows needs the solver.

## Links

[01-trust-zones-and-processes](../architecture/01-trust-zones-and-processes.md) · [ADR-0004](0004-minimal-rust-surface.md) · [ADR-0021](0021-engines-decide-llms-explain.md) · [ADR-0029](README.md#adr-0029)
