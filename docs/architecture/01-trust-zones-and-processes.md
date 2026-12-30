Status: target design (v1) · Implemented: — (stub)

# 01 — Trust zones and processes

The node is split by **trust**, not by language. One privileged process, `hostd`, holds every secret, the only database handle and all network access, and it launches every other process inside its own sandbox. Everything LLM-driven or third-party runs unprivileged.

## Processes

| Process              | Code                 | Language / runtime                                                                         | Role                                                                                                                                                                                                                         | Holds                                   | Can reach                                               |
| -------------------- | -------------------- | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- | ------------------------------------------------------- |
| `hostd` (host)       | `apps/host`          | TypeScript, Bun, `bun build --compile` binary                                              | **Harness kernel**: tool dispatch, permissions, hooks, approvals, sessions, memory. Plus store, vault, registry, egress gateway, scheduler, launcher, `node` MCP server, MCP client, transport, bundle builder, updater, CLI | Tokens, keys, the only DB handle        | Network (as the egress gateway); its children's sockets |
| `agentd`             | `apps/agentd`        | TypeScript (Bun; Node if spike (b) requires it, see [ADR-0005](../adr/README.md#adr-0005)) | **Harness runtime**: agent loop on the OpenAI Agents SDK, main agent, subagents, context assembly, compaction, skills loader. Second entry `agentd import` (v1.1) runs skill/pack importers jailed                           | Nothing secret                          | Its own host socket only                                |
| `hn-jail`            | `crates/hn-jail`     | Rust                                                                                       | Sandbox launcher: applies the per-OS sandbox to one child, then execs it                                                                                                                                                     | Nothing                                 | —                                                       |
| `engined`            | `crates/engined`     | Rust                                                                                       | Deterministic solver (OR-Tools CP-SAT behind feature `cpsat`), JSON over stdio                                                                                                                                               | Typed constraints only                  | Nothing                                                 |
| `llama-server`       | prebuilt (llama.cpp) | C++                                                                                        | Local models: quarantined reader, embeddings, offline main agent                                                                                                                                                             | Model weights                           | Reached only through the host's `/llm/*` proxy          |
| Stdio MCP servers    | user-registered      | any                                                                                        | Local connectors (`mcp-stdio`)                                                                                                                                                                                               | Secrets injected at spawn, per manifest | Hosts in their manifest, via the host proxy             |
| Skill scripts (v1.1) | imported skills      | Python, Node, shell                                                                        | `run_skill_script`                                                                                                                                                                                                           | Per-skill secrets only                  | v1.1: no network, no sockets                            |

The desktop app (`apps/desktop`, Tauri 2) is a **client**, not a parent: the node runs as an OS service and keeps running when the tray quits ([13](13-deployment.md)).

## Process model

```mermaid
flowchart TB
  subgraph TH["trusted-host zone"]
    hostd["hostd<br/>harness kernel · store · vault · registry<br/>egress gateway · scheduler · launcher<br/>node MCP server · MCP client · transport"]
    db[("SQLCipher DB<br/>+ sqlite-vec + FTS5")]
    kc[("OS keychain")]
    hostd --- db
    hostd --- kc
  end
  subgraph JAIL["sandboxed children (each launched via hn-jail)"]
    agentd["agentd<br/>harness runtime"]
    mcp["stdio MCP servers"]
    scripts["skill scripts (v1.1)"]
    engined["engined"]
    llama["llama-server"]
  end
  agentd -- "own socket: tool calls + model calls" --> hostd
  mcp -- "own socket: MCP + proxy" --> hostd
  scripts -- "stdio only" --> hostd
  engined -- "stdio JSON" --> hostd
  hostd -- "/llm/* local" --> llama
  hostd -- "egress gateway" --> net(("Internet"))
```

Children are **siblings**, never nested: `agentd` never launches anything. Only the host's `launcher` module spawns, and only through `hn-jail` ([C-06](../../CONSTRAINTS.md#c-06)).

## Trust zones (runtime)

| Zone              | Runs                                                      | Holds                                              | Can reach                                   |
| ----------------- | --------------------------------------------------------- | -------------------------------------------------- | ------------------------------------------- |
| Host `hostd`      | Kernel and all privileged modules                         | Tokens, keys, DB                                   | Network as egress gateway; children         |
| `agentd`          | Agent loop, main agent, subagents, context, skills loader | Nothing secret ([C-01](../../CONSTRAINTS.md#c-01)) | The host's socket only                      |
| Stdio MCP servers | `mcp_server` entries of kind `mcp-stdio`                  | Secrets injected at spawn                          | Manifest hosts, via the host proxy          |
| Skill scripts     | Scripts from imported `SKILL.md` folders                  | Per-skill secrets only                             | Nothing ([C-08](../../CONSTRAINTS.md#c-08)) |
| `engined`         | CP-SAT                                                    | Typed constraints                                  | Nothing ([C-08](../../CONSTRAINTS.md#c-08)) |

Code-level zones (`trusted-host`, `runtime`, `client`, `shared`, `edge`, `dev`, `data`) and their import rules are in [12](12-repo-and-boundaries.md).

## IPC

| Channel                | Between                                   | Carries                                                                                                                                                                                                                                                                                                                            |
| ---------------------- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `node` MCP server      | agentd → hostd                            | Every core, MCP and pack tool call, as `tool.call` on the child's one socket. MCP tools from connectors are re-exported here; agentd is never an MCP client of anything else ([C-02](../../CONSTRAINTS.md#c-02))                                                                                                                   |
| `/llm/*` reverse proxy | agentd → hostd → provider or llama-server | Model calls. They travel as IPC messages on agentd's one socket ([ADR-0042](../adr/README.md#adr-0042)); the host attaches keys and enforces data class, so routing in agentd is advisory only ([C-03](../../CONSTRAINTS.md#c-03), [C-04](../../CONSTRAINTS.md#c-04))                                                              |
| `/mcp/*` reverse proxy | stdio MCP server → hostd → internet       | A connector's own outbound HTTP, restricted to its manifest hosts. Not built: how it travels over the server's socket is open (WS03-P5). The gateway's `/mcp/<server>` route serves only the host's MCP client, for remote servers                                                                                                 |
| Local endpoint         | CLI, tray, desktop UI → hostd             | Questions and their progress, approvals, memory, status and stop, in a contract of its own ([ADR-0046](../adr/README.md#adr-0046)). Version 1.1 adds questions of a run, the budget, and the user's own rules and agents ([ADR-0050](../adr/README.md#adr-0050)). hostd serves it, and `hn` uses it for everything but `hn replay` |
| stdio JSON             | hostd ↔ engined, hostd ↔ skill scripts    | Typed solver I/O (`solve-request`, `solve-result`); script I/O                                                                                                                                                                                                                                                                     |

- Transport is a Unix domain socket (named pipe on Windows), newline-delimited JSON-RPC.
- **One socket per child**, mode 0600, owned by the host user, peer credentials checked. Caller identity is _which socket_ the call arrived on, never a field in the message ([C-09](../../CONSTRAINTS.md#c-09)).
- **Local clients** connect to a socket in the private data directory (a named pipe on Windows). Whoever can open it is the user; no jailed child can ([ADR-0046](../adr/README.md#adr-0046)). The page of the desktop app cannot open it: the app does, on a connection beside that of the tray, and sends on only the requests of its list. The page never sees the key or the place of the endpoint.
- **Run identity:** the host mints an opaque run-scope handle for each agent run (tools, data clearance, risk ceiling, budget, spawn depth) and checks it on every call. agentd presents handles; it cannot mint or widen them ([C-10](../../CONSTRAINTS.md#c-10), [C-11](../../CONSTRAINTS.md#c-11)).
- Approval pause and resume state (the SDK's interruption state) is persisted by the host, so a run resumes hours later after an approval on the phone. agentd hands it over with `run.pause` and gets it back in `run.resume` ([ADR-0034](../adr/README.md#adr-0034)).

## OS identities

- Linux and Docker: children run as the OS user of hostd, in a jail and a cgroup of their own ([ADR-0041](../adr/README.md#adr-0041)).
- Windows: children run as the OS user of hostd, each in an AppContainer of its own without capabilities, and in a job object ([ADR-0052](../adr/README.md#adr-0052)). Two hostile children that are up together are not kept apart, so hostd counts them as one ([threat model](../security/threat-model.md#residual-risks)).
- macOS: per-child Seatbelt profile.

Details per OS in [07](07-sandbox-and-egress.md).

## Host-internal module discipline

Inside `apps/host`, privileged primitives are confined to one module each: network only in `src/egress/` ([C-03](../../CONSTRAINTS.md#c-03)), process spawning only in `src/launcher/` ([C-06](../../CONSTRAINTS.md#c-06)), SQLite only in `src/store/` ([C-01](../../CONSTRAINTS.md#c-01)) and keychain only in `src/vault/` (module convention; no mechanical rule yet, see [12](12-repo-and-boundaries.md#gaps)). The host never parses untrusted pack or skill files in-process; those are parsed in a jailed `agentd import` worker and arrive as validated JSON ([C-30](../../CONSTRAINTS.md#c-30)). Module layout: `src/harness/{dispatch,permissions,hooks,approvals,sessions,memory}` and `src/{store,vault,registry,egress,scheduler,launcher,mcp/server,mcp/client,transport,bundle,update,cli,platform}`.

## Host language gate

The host is TypeScript on Bun subject to the week-1 spike (SQLCipher and sqlite-vec inside a Bun-compiled binary on six targets, keychain access, memory on a Raspberry Pi 4). If it fails, only the host is rewritten in Rust behind the **same IPC contract**; agentd and clients are unaffected. Go/no-go criteria and targets: [ADR-0003](../adr/README.md#adr-0003).

## Residual risk

All subagent runs share one `agentd` process. A code-execution bug in agentd exposes every active run's scope at once. This is why v1 has no general code-execution tool and why run scopes are host-minted and checked per call. See [security/threat-model.md](../security/threat-model.md).

Decisions: [ADR-0002](../adr/README.md#adr-0002), [ADR-0003](../adr/README.md#adr-0003), [ADR-0004](../adr/README.md#adr-0004), [ADR-0006](../adr/README.md#adr-0006), [ADR-0017](../adr/README.md#adr-0017), [ADR-0019](../adr/README.md#adr-0019), [ADR-0020](../adr/README.md#adr-0020) · Constraints: [C-01](../../CONSTRAINTS.md#c-01), [C-02](../../CONSTRAINTS.md#c-02), [C-03](../../CONSTRAINTS.md#c-03), [C-06](../../CONSTRAINTS.md#c-06), [C-09](../../CONSTRAINTS.md#c-09), [C-10](../../CONSTRAINTS.md#c-10), [C-24](../../CONSTRAINTS.md#c-24), [C-30](../../CONSTRAINTS.md#c-30)
