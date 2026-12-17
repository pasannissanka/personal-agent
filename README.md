# Home Node

A self-hosted personal agent node. It runs on your own computer or NAS, holds your tokens and data, and lets an AI agent work for you from your phone without handing anyone else the keys.

> **Status: pre-alpha · phase 0 · stubs only.** The repository contains design documents, contracts and runnable stubs. Nothing here is usable as a product yet. See [docs/plan/STATUS.md](docs/plan/STATUS.md).

## How it works

- **One privileged process.** `hostd` is the only component that holds the database, the vault and integration tokens, and the only one that talks to the outside world.
- **Agents are jailed.** The agent runtime (`agentd`), stdio MCP servers, skill scripts and the solver (`engined`) run as children of `hn-jail`, an OS sandbox that fails closed.
- **All egress is gated.** LLM providers and remote MCP servers are reached only through hostd's egress gateway, with per-run data-class taint and an audit trail.
- **The relay is blind.** Phones and web clients connect over a Noise IK channel through a relay that forwards ciphertext and never sees plaintext.
- **Specs, not use cases.** The app ships contracts, a registry and a generated-UI runtime; what it does for you is installed as packs, rendered from signed data.

```mermaid
flowchart LR
  clients["Clients<br/>Android, iOS, web, desktop tray"]
  relay["Relay (blind)<br/>forwards ciphertext"]
  subgraph hostd["hostd (trusted host)"]
    kernel["Harness kernel"]
    store["Store"]
    vault["Vault"]
    egress["Egress gateway"]
  end
  subgraph jail["hn-jail children (sandboxed)"]
    agentd["agentd<br/>harness runtime"]
    mcp["stdio MCP servers"]
    skills["Skill scripts"]
    engined["engined"]
  end
  ext["LLM providers<br/>Remote MCP servers"]

  clients <-- "Noise IK" --> relay
  relay <-- "Noise IK" --> hostd
  hostd --> jail
  egress --> ext
```

Details: [docs/architecture/](docs/architecture/README.md) (start with [trust zones and processes](docs/architecture/01-trust-zones-and-processes.md)).

## Repository map

| Path               | What lives there                                              |
| ------------------ | ------------------------------------------------------------- |
| `apps/host`        | `hostd`: kernel, store, vault, registry, egress gateway (Bun) |
| `apps/agentd`      | Harness runtime, runs jailed                                  |
| `apps/relay`       | Blind relay (Cloudflare Worker)                               |
| `apps/client`      | Mobile and web client                                         |
| `apps/desktop`     | Tauri tray and installer (from phase 2)                       |
| `crates/hn-jail`   | OS sandbox launcher (Rust)                                    |
| `crates/engined`   | CP-SAT solver engine (Rust)                                   |
| `crates/hn-specs`  | Rust types generated from the committed specs                 |
| `packages/*`       | Shared TypeScript libraries (`@hn/*`)                         |
| `packs/`, `specs/` | Built-in packs; contracts, migrations and golden fixtures     |
| `evals/`, `e2e/`   | Eval suites with recorded responses; end-to-end tests         |
| `tools/*`          | Repo tooling, including `repo-guard`                          |
| `docs/`            | All documentation; index in [docs/README.md](docs/README.md)  |

## Quick start

Works today (stubs only; it checks that the toolchain and guardrails are green):

```sh
mise install        # Node, pnpm, Bun, Rust toolchain
pnpm install
pnpm verify         # lint, typecheck, tests, boundaries, guards, specs, docs, rust
cargo check --workspace
```

`pnpm verify:fast` runs only what your change affects. Contributor setup: [docs/dev/](docs/dev/).

## Roadmap

Scope of record: [docs/plan/roadmap.md](docs/plan/roadmap.md).

- **v1** (phases 0-6): the core end to end. Two reference packs on Android, the node as the only privileged process, generated UI as signed data.
- **v1.1** (phase 7): skills import. Outside skills (`SKILL.md`, `AGENTS.md`, Cursor `.mdc`, `.claude/commands`) come in with sandboxed scripts and never widen tools.
- **v2**: breadth and the paid tier; unscheduled.

## Security

- Report vulnerabilities privately: [SECURITY.md](SECURITY.md).
- Non-negotiable invariants (C-01 to C-30): [CONSTRAINTS.md](CONSTRAINTS.md).
- Threat model and sandbox design: [docs/security/](docs/security/).

## Documentation

Everything is indexed by task in [docs/README.md](docs/README.md). Decisions and rejected options live in [docs/adr/](docs/adr/README.md).

## Built with coding agents

This repo is developed with AI coding agents and is set up for them. Rules for any agent are in [AGENTS.md](AGENTS.md); Claude Code specifics are in [CLAUDE.md](CLAUDE.md) and `.claude/`.

## Contributing

Pre-alpha with a solo maintainer, so reviews are best-effort. Read [CONTRIBUTING.md](CONTRIBUTING.md) first, and the [Code of Conduct](CODE_OF_CONDUCT.md).

## License

[Apache-2.0](LICENSE). See [NOTICE](NOTICE).
