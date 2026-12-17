---

id: ADR-0020
title: Run the node as an OS service; the desktop app is a client
status: Accepted
date: 2026-12-17
deciders: [maintainer]
source: Implementation doc › Build, release and local dev; Decision log (Desktop node); Overview doc › Packaging
supersedes: []
constraints: []
tags: [desktop, deployment]
---

# ADR-0020: Run the node as an OS service; the desktop app is a client

## Context

The node must keep computing plans and draining the relay mailbox whether or not a window is open. If the Tauri tray app were the node's parent process, quitting the tray would stop the node. Headless installs (NAS, home servers) have no desktop at all.

## Decision

The node bundle (`hostd`, `agentd`, `hn-jail`, `engined`, `llama-server`) runs as a per-user **OS service** (launchd, systemd, Windows Service); the Tauri app installs, updates and supervises it but is not its parent.

- Tauri does the tray, autostart, a local-socket bridge, pairing QR and connector install cards, showing the Expo web export.
- A Docker image with a non-root user covers headless nodes.

## Options considered

| Option                                 | Pros                                   | Cons                              | Why not                    |
| -------------------------------------- | -------------------------------------- | --------------------------------- | -------------------------- |
| OS service; Tauri is a client (chosen) | Node keeps running when the tray quits | Three service managers to support | —                          |
| Tauri as parent process                | Simple lifecycle                       | Quitting the tray stops the node  | Fails the core requirement |

## Consequences

- **Easier:** headless and desktop nodes share one bundle.
- **Harder:** phase 2 gate needs install smoke tests on three OSes and Docker.

## Revisit when

A platform forbids per-user services for unsigned or sandboxed apps.

## Links

[13-deployment](../architecture/13-deployment.md) · [01-trust-zones-and-processes](../architecture/01-trust-zones-and-processes.md) · [ADR-0024](0024-signed-releases-and-updates.md)
