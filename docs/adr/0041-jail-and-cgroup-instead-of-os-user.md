---
id: ADR-0041
title: Run children as hostd's own OS user on Linux, held by the jail and a cgroup
status: Accepted
date: 2026-12-24
deciders: [maintainer]
source: WS03-P1-08
supersedes: []
constraints: [C-01, C-06, C-07, C-08]
tags: [sandbox, security, hn-jail]
decision: On Linux and Docker children keep the OS user of hostd. The jail is the boundary, and a cgroup per child limits and kills it. This replaces the separate OS user of ADR-0002.
---

# ADR-0041: Run children as hostd's own OS user on Linux, held by the jail and a cgroup

## Context

[ADR-0002](0002-split-processes-by-trust.md) says that agentd runs as a separate OS user on Linux and Docker. `hostd` has to run as the user who owns the keychain entry ([ADR-0037](0037-vault-key-in-keychain.md)), and a normal user cannot start a process as somebody else without a program that has root rights. `hn-jail` already hides the files, processes and network of that user from the child. It sets no resource limits, and a child leaves the process group of `hn-jail`, so killing the group does not reach all of it.

## Decision

On Linux and Docker a child runs as the OS user of `hostd`. The jail keeps it from that user's data, and a cgroup v2 group per child limits it. This changes one point of ADR-0002; the rest of it stands.

- **Limits.** The launcher makes the group and sets memory (no swap), processes and threads, and processor time. `hn-jail` joins it before it starts anything, and sets no limits itself.
- **No limits, no child.** `hostd` needs a cgroup that is delegated to it and holds no other process, such as a systemd unit with `Delegate=yes`. Otherwise the launch is refused (C-07).
- **Killing.** The launcher kills the whole group, and only an empty group counts as success.
- **Crash of hostd.** The kernel kills `hn-jail`, and with it the jail, when `hostd` dies. A record in the data directory, written before anything else is made, lets the first launch of the next `hostd` remove the directories and the group.

## Options considered

| Option                                                    | Pros                                                | Cons                                                                                                              | Why not                                                   |
| --------------------------------------------------------- | --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Same user, jail and cgroup (chosen)                       | No root rights and no setup beyond the service file | One barrier: whoever breaks out of the jail has the rights of `hostd`'s user                                      | —                                                         |
| Separate user through `newuidmap` and a subordinate range | A second barrier after a breakout                   | A setuid helper and a range in `/etc/subuid` on every machine; `hostd` cannot signal its own children             | Too much setup for a home computer; it can be added later |
| `hostd` as root, children as another user                 | Simple to switch users                              | The process with the network and all secrets would be root, and a system service cannot reach the user's keychain | A worse trade than the one it repairs                     |
| `setrlimit` in `hn-jail`                                  | Works without a cgroup                              | Counts per process or per user, not per child; a fork bomb would stop `hostd` too                                 | Does not limit what a child starts                        |

## Consequences

- **Easier:** installing on Linux; the same model in a container.
- **Harder:** `hostd` cannot run from an ordinary terminal without a cgroup of its own, for example from `systemd-run --user --scope -p Delegate=yes`. A Docker container needs a writable cgroup.
- **Debt accepted:** a kernel bug that lets a child out of the jail gives it the rights of `hostd`'s user, the keychain included. Landlock and seccomp make that harder; nothing stands behind them.
- **Follow-up:** limits and calls of children with a manifest (WS03-P1-09); limits on macOS, which has no cgroups (WS03-P1-03); the systemd unit and the container setup (P2). Windows keeps its sandbox user.

## Revisit when

A child escapes the jail, `hostd` moves to a service account of its own, or the installer gets root rights for another reason.

## Links

[07-sandbox-and-egress](../architecture/07-sandbox-and-egress.md) · [ADR-0002](0002-split-processes-by-trust.md) · [ADR-0017](0017-os-sandboxing-via-hn-jail.md) · [threat model](../security/threat-model.md)
