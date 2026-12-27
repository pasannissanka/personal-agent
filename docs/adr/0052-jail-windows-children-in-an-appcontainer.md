---
id: ADR-0052
title: Jail Windows children in an AppContainer
status: Proposed
date: 2026-12-27
deciders: [maintainer]
source: WS03-P2-02, OQ-08
supersedes: []
constraints: [C-01, C-03, C-06, C-07, C-08, C-09]
tags: [sandbox, security, hn-jail, windows]
decision: On Windows a child runs in an AppContainer of its own, without capabilities and in a job object. This replaces the sandbox user, the write-restricted token and the WFP rules of ADR-0017. Windows stays in v1 if the boundary suite passes with the real children.
---

# ADR-0052: Jail Windows children in an AppContainer

## Context

[ADR-0017](0017-os-sandboxing-via-hn-jail.md) plans a sandbox user, a write-restricted token and rules of the Windows Filtering Platform (WFP). [OQ-08](../plan/open-questions.md) asks whether that is ready for v1. A trial (WS03-P2-02) built it on a Windows Server 2025 runner around a probe child, with `hostd`'s side as a standard user, and an AppContainer beside it for comparison. Each target was first reached without a jail.

| Boundary test                               | Sandbox user, token and WFP                                                                                                   | AppContainer                                                            |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Database and key file in the user's profile | Green                                                                                                                         | Green                                                                   |
| Database in a folder that all users read    | **Red**                                                                                                                       | Green                                                                   |
| Key store                                   | Green                                                                                                                         | Green                                                                   |
| `hostd`'s local pipe                        | Green for writing, **red** for opening it to read                                                                             | Green                                                                   |
| `hostd`'s memory                            | **Red**; green once the logon SID is taken out of the token                                                                   | Green                                                                   |
| Another child: memory, handles, ending it   | **Red**; green with that change and a closed access list on the process                                                       | Green                                                                   |
| Another child: its files                    | Green for writing, **red** for reading                                                                                        | Green                                                                   |
| Network: TCP and UDP                        | **Red**: a thread that takes the anonymous token, or a more restricted copy of its own, is no longer the user of the WFP rule | Green, from those threads too                                           |
| Network: DNS and ping                       | **Red**: Windows sends them for the child                                                                                     | Green                                                                   |
| Memory, processes, processor time, killing  | Green (job object)                                                                                                            | Green (the same job object)                                             |
| Missing primitive (C-07)                    | Green: no rules, a disabled user and a stopped logon service each refuse the child                                            | Not tested. It needs no setup that can be missing, but the API can fail |

## Decision

On Windows `hn-jail` starts each child in an AppContainer of its own, without capabilities, inside a job object. This replaces the Windows row of ADR-0017; the rest of it stands.

- **Windows stays in v1** on one condition: the boundary suite passes on Windows with the real children (`P2-GATE-04`). Otherwise scope valve 2 applies.
- **Identity.** Each child gets its own AppContainer name. Its SID gets access to `$SELF` and `$TMP` and to nothing else. Children run as the user of `hostd`, as on Linux ([ADR-0041](0041-jail-and-cgroup-instead-of-os-user.md)).
- **Channel.** The child inherits only the handles that it needs, unnamed pipes among them. No network capability and no loopback exemption is ever given.
- **Limits.** The job object limits memory, processes and processor time, and ends the child when `hostd` dies.
- **Until then** `hn-jail` on Windows refuses every child (C-07).

## Options considered

| Option                                       | Pros                                                                                  | Cons                                                                                                                                       | Why not                                        |
| -------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------- |
| AppContainer (chosen)                        | Green above; no administrator, no extra user, no password to keep                     | Files of a child need an access entry; some programs do not start in one                                                                   | —                                              |
| Sandbox user, restricted token and WFP rules | Runs nearly any program; `srt` uses it, and Codex a close relative                    | Red above. Naming the anonymous user in the rule closes one of the two ways around it, not the other. Needs an administrator for the setup | A child reaches the network (C-03)             |
| Microsoft Execution Containers (MXC)         | Microsoft's own sandbox for agents, with an AppContainer on Windows; released in 2026 | A new dependency around the privileged part, and announced for Windows 11                                                                  | We need one small part of it. Look again later |
| Scope valve 2 now                            | No work                                                                               | No agents on Windows in v1                                                                                                                 | The trial gives no reason for it               |

## Consequences

- **Easier:** the installer needs no administrator for the jail. DNS, which no rule for a user can stop, is closed.
- **Harder:** the backend must set and remove access entries on the child's files. A program must have a valid standard input: Bun 1.5.0 crashes at the start without one, and runs with one. Node 22 runs as well.
- **Debt accepted:** one barrier, as on Linux: whoever breaks out has the rights of `hostd`'s user.
- **Not proven:** the real `agentd`; a way out through WMI or the task scheduler, because that test did not work without a jail either; whether anyone can reach a port that the child opens; Windows 11, as the runner is a server.
- **Follow-up:** WS03-P2-03 (backend) and WS03-P2-04 (launcher, `agentd` and the boundary suite).

## Revisit when

`agentd` or a common MCP server cannot run in an AppContainer, a child leaves it, or the boundary suite is not green by the P2 exit.

## Links

[07-sandbox-and-egress](../architecture/07-sandbox-and-egress.md) · [ADR-0017](0017-os-sandboxing-via-hn-jail.md) · [last run of the trial](https://github.com/pasannissanka/personal-agent/actions/runs/52065999939) · code: `spike/windows-jail` on the branch `claude/windows-jail-trial-179834914030886`, never merged · [srt, on the limits of its Windows path](https://github.com/anthropic-experimental/sandbox-runtime) · [Codex's Windows sandbox](https://openai.com/index/building-codex-windows-sandbox/) · [MXC](https://blogs.windows.com/windowsdeveloper/2026/10/07/microsoft-execution-containers-policy-driven-containment-for-ai-agents/)
