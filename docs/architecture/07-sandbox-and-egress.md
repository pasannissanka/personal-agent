Status: target design (v1) · Implemented: hn-jail on Linux, the launcher for agentd, engined and stdio MCP servers, and the egress gateway, which Dispatch calls for model calls; the rest is a stub

# 07 — Sandbox and egress

Anything LLM-driven or third-party runs unprivileged: `agentd`, local MCP servers, skill scripts, `engined`, importers. Only the host holds secrets and the database, only the host launches children, and every child is launched through `hn-jail` ([C-06](../../CONSTRAINTS.md#c-06)). Unlike Claude Code, local MCP servers never run unsandboxed. Zones and processes: [01](01-trust-zones-and-processes.md).

## hn-jail per OS

`crates/hn-jail` (Rust) applies the sandbox, then execs the child. It follows the open-source `srt` pattern used by Claude Code and Codex.

| Target                 | Mechanism                                                                                  | Network                                                |
| ---------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| macOS                  | Seatbelt profile generated per child, deny by default                                      | No socket rule; one inherited host socket              |
| Linux                  | bubblewrap namespaces + seccomp + Landlock (ABI 4+)                                        | No network namespace access; one inherited host socket |
| Windows                | AppContainer without capabilities, in a job object ([ADR-0052](../adr/README.md#adr-0052)) | None; inherited pipes to hostd                         |
| Docker (headless node) | Container per connector: all capabilities dropped, read-only root, no host network         | Proxy sidecar                                          |
| All (later)            | wasmtime + WASI capability handles for first-party and agent-authored tools                | Host allowlist                                         |

Platform-specific code is selected with `cfg(target_os)`; Linux-only crates (Landlock, seccomp) are target-gated. `unsafe` is confined and annotated ([C-25](../../CONSTRAINTS.md#c-25)).

### Linux layers

`hn-jail` starts bubblewrap, which runs `hn-jail` again inside the new namespaces. That inner run adds Landlock and seccomp, then becomes the child. How the launcher calls it: [crates/hn-jail/README.md](../../crates/hn-jail/README.md).

| Layer      | What it does                                                                                                                                                                                            |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Namespaces | New user, process, network, IPC, host-name and cgroup namespaces. Only the paths of the profile are mounted, everything but `$TMP` read-only. No `/proc`, no `/etc`, and `/dev/null` as the only device |
| Landlock   | The same paths again. The child cannot execute other files directly or create a socket file. No TCP                                                                                                     |
| seccomp    | `socket` and `socketpair` only for `AF_UNIX`, or not at all when the profile has no network. A deny list (below) for the rest                                                                           |

**Linux system calls.** Denied: `io_uring_*`; `ptrace`, `process_vm_*`, `pidfd_getfd`, `kcmp`; `unshare`, `setns`, `clone` with a namespace flag, and all mount calls; `execveat`, `name_to_handle_at`, `open_by_handle_at`; `bpf`, `perf_event_open`, `userfaultfd` and the keyring; module, kexec, reboot, swap, quota, clock and log administration; the `TIOCSTI` and `TIOCLINUX` ioctls. `clone3` returns `ENOSYS`, because a filter cannot read its flags and the C library then uses `clone`. The list is in `crates/hn-jail/src/seccomp.rs`. It is a deny list because a JavaScript runtime needs too many calls for an allow list to stay correct.

The execution rule is hardening and not a boundary: a child can still run code of its choice inside its jail, for example through the program loader. That code has the same restrictions.

**Landlock floor: ABI 4** (Linux 6.7), the first with network rules. ABI 6 adds scoping of signals and abstract sockets, which the process and network namespaces already give. Kernels checked on 2026-12-23:

| Kernel                                             | Landlock                                                                                                   |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Ubuntu 24.04 (x86-64 and arm64)                    | ABI 4 or later; run by the `jail` CI job                                                                   |
| Raspberry Pi OS (`rpi-6.6.y`, `rpi-6.12.y` config) | **Not built in**: the config does not set `CONFIG_SECURITY_LANDLOCK`, so children are refused at any floor |
| WSL 2, 5.15                                        | ABI 1: refused                                                                                             |

## Profiles per child kind

Profiles are data under `crates/hn-jail/profiles/` with golden-file tests ([C-08](../../CONSTRAINTS.md#c-08)). They are compiled in and chosen by name; no file on the node and no environment variable changes one. A profile is a ceiling: the launcher lets a manifest narrow it, never widen it. The launcher picks `$SELF` and `$TMP` from directories it owns.

| Child                         | Filesystem                                                                 | Network                              | Secrets                                    |
| ----------------------------- | -------------------------------------------------------------------------- | ------------------------------------ | ------------------------------------------ |
| `agentd`                      | Home unreadable; reads its binary and the system runtime, writes nothing   | Its host socket only                 | None ([C-01](../../CONSTRAINTS.md#c-01))   |
| Stdio MCP server              | Manifest `fs`, at most read `$SELF`, `$TMP`, write `$TMP`; home unreadable | Manifest hosts, over its host socket | Manifest `secrets`, injected at spawn only |
| Skill script (v1.1)           | Per the skill's manifest; home unreadable                                  | **None, no sockets**                 | Per-skill only                             |
| `engined`                     | Home unreadable                                                            | **None**                             | None                                       |
| `agentd import` worker (v1.1) | Per its profile; home unreadable                                           | Host socket only (returns JSON)      | None                                       |

Environment is scrubbed to an allowlist.

### Resource limits

On Linux the launcher makes one cgroup v2 group per child, sets its limits and hands it to `hn-jail`, which joins it before it starts anything ([ADR-0041](../adr/README.md#adr-0041)). Stopping a child kills the whole group. When hostd itself is killed, the kernel kills `hn-jail` and with it the jail; the first launch of the next hostd removes the directories and groups that are left, from records in `<data directory>/children`.

| Child            | Memory                            | Processes and threads  | Processor time |
| ---------------- | --------------------------------- | ---------------------- | -------------- |
| `agentd`         | 1 GiB, no swap                    | 256                    | one processor  |
| `engined`        | 1 GiB, no swap                    | 64                     | one processor  |
| Stdio MCP server | `mem_mb` of its manifest, no swap | `pids` of its manifest | one processor  |

On Windows the job object of `hn-jail` sets the same limits, with two differences: only processes are counted, not threads, and the memory limit is on what the child commits. Stopping a child ends `hn-jail`, and Windows ends the child with it, also when hostd itself is killed.

engined runs for one request and is then stopped. It has 60 seconds and may write 256 KiB; over either, the launcher kills it.

A stdio MCP server also has limits per call. While a call runs, the launcher watches it from outside: over `call_timeout_s` of time or `cpu_s` of processor time, it kills the server. Processor time cannot be split between calls that overlap, so each call counts all that the server uses while it runs. On Windows the launcher cannot read the processor time. A server has at most one processor, so there a call ends after `cpu_s` of time, also when it only waited.

### Stdio MCP servers

- **Files.** The launcher copies the server's installed files into a directory of its own, which becomes `$SELF`. The server cannot change the original.
- **Manifest.** It can only take grants away from the profile. `fs.read` may name `$SELF` and `$TMP`, `fs.write` only `$TMP` (which includes reading it), and an empty `network.allow` means no host socket. A manifest that asks for anything else is refused, not trimmed.
- **Secrets.** Their values reach `hn-jail` in its environment, never on a command line, which every user of the machine can read. Only the environment names in the manifest reach the server.
- **Stdio.** The server gets pipes for its input and output. Bun gives a child sockets, so `hn-jail` copies between the two. Its error output is dropped: it can hold user content ([C-26](../../CONSTRAINTS.md#c-26)).

## Fail closed

If a required primitive is unavailable, the child does **not** start and Doctor reports why ([C-07](../../CONSTRAINTS.md#c-07)). There is no silent unjailed fallback.

| Condition                                                                            | Result                                                                                   |
| ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| No cgroup v2 group that is delegated to hostd and holds no other process             | Child refused (`launcher.no_limits`)                                                     |
| Landlock ABI < 4                                                                     | Child refused                                                                            |
| Unprivileged user namespaces blocked (e.g. Ubuntu 24.04+ AppArmor without a profile) | Child refused; Doctor shows the fix                                                      |
| Seatbelt profile error                                                               | Child refused                                                                            |
| AppContainer, its access entries or the job object cannot be made (Windows)          | Child refused                                                                            |
| Dev mode `HN_DEV_UNJAILED=1`                                                         | agentd runs unjailed with a loud banner; refused when `CI=true`; inert in release builds |

## IPC sockets

One socket per child, created by the launcher as a connected pair and inherited by the child as an open file descriptor; it has no path that another process could open. Identity = socket ([C-09](../../CONSTRAINTS.md#c-09)). A child whose profile has no network gets none. A stdio MCP server cannot connect to agentd's socket and vice versa (boundary test).

## Egress gateway

`apps/host/src/egress` is the **single choke point** for outbound traffic ([C-03](../../CONSTRAINTS.md#c-03)). No other module, and no child, reaches the network directly.

| Function               | Detail                                                                                                                                                                                                                                                                                                             |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Reverse proxy          | `/llm/*` (model providers, llama-server) for children, over their one socket ([ADR-0042](../adr/README.md#adr-0042)); `/mcp/*` (remote MCP servers) for the host's own MCP client                                                                                                                                  |
| Allowlist              | Only the configured model providers and remote MCP servers. Manifest hosts per connector follow with WS03-P5                                                                                                                                                                                                       |
| Denylist               | https to a host name only. Every address of the name must be public, and the connection goes to the address that was checked (SSRF, DNS rebinding). Redirects are not followed                                                                                                                                     |
| Token attachment       | Each server gets its own bearer token and no other; attached only here, and children never see it. Resource indicators (RFC 8707) come with OAuth                                                                                                                                                                  |
| Data-class enforcement | A model call is refused when the run's mark is more private than the tier or the job allows ([C-04](../../CONSTRAINTS.md#c-04)). A run on the local tier reaches no cloud tier. For MCP the host's client checks it, which knows what the server may receive (WS06-P1-02)                                          |
| Metering               | Each model request is a turn and needs budget, or it gets 402. Its cost comes from the token count in the answer and the prices in the routing file. Without a count, each byte costs a token ([ADR-0045](../adr/README.md#adr-0045))                                                                              |
| Spending limits        | Each row of the audit log holds the request's cost. A paid model request gets 402 once all runs together have spent `maxBudget` in the current 8-hour window (`egress.window_limit`) or `maxWeeklyBudget` since Monday (`egress.weekly_limit`), both from the routing file ([ADR-0047](../adr/README.md#adr-0047)) |
| Request contents       | A model request is built anew from known fields, at every level. Only function tools and inline images pass, so that a provider has nothing to fetch or run                                                                                                                                                        |
| Time limits            | A response must begin within 5 minutes, name lookup included, and end within 30                                                                                                                                                                                                                                    |
| Audit log              | Table `egress_log`: a row with run, route, host and size before the request goes out; how it ended, status and answer size after it. No row, no request. Input to `tools/egress-audit`                                                                                                                             |

**Model providers.** `model-providers.json` in the data directory names each provider as the routing file does. hostd reads it at the start. With a wrong entry no provider is used, and the local tier goes on.

```json
{
  "example-cloud": {
    "url": "https://api.example.com/v1",
    "secretRef": "provider/example-cloud"
  }
}
```

`secretRef` is where the vault holds the key; the key itself never stands in the file. `hn setup` writes both.

**Egress audit.** `tools/egress-audit` runs a canary corpus through the node and asserts that no email or DM text, and no `local_only` field, leaves. It runs on PRs and is a release gate ([14](14-testing-and-evals.md)).

## OS identities

- Host runs as a separate process with a short, audited dependency allowlist (`apps/host/deps.allowlist.json`, [C-05](../../CONSTRAINTS.md#c-05)).
- Linux and Docker: children run as the OS user of hostd, and the jail is the boundary ([ADR-0041](../adr/README.md#adr-0041)). The Docker image runs as a non-root `homenode` user.
- Windows: children run as the OS user of hostd, each in an AppContainer with an identity of its own ([ADR-0052](../adr/README.md#adr-0052)).

## Build order

Egress gateway and vault-attached tokens → Linux sandbox (P1) → macOS and Windows (P2) → WASM tools (v2) → per-connector containers for Docker nodes.

## Known caveats

- macOS `sandbox-exec` is deprecated but still used by Codex, Claude Code and Chrome.
- Ubuntu 24.04+ needs an AppArmor profile for user namespaces. Ours (`apps/desktop/service/linux/apparmor`) lets the installed `hn-jail` start a bubblewrap that may make the namespace, and keeps its child restricted. It stops ordinary calls of bubblewrap, not a program that attacks `hn-jail` on purpose. Tests from a checkout use the wider `bwrap-userns-restrict` of the `apparmor-profiles` package.
- Bun must start without `/proc`, which no profile grants. 1.4.4 aborts there; the pin is 1.5.0, and a launcher test starts it in the real jail.
- A sandbox user with a write-restricted token and WFP rules did not hold in our trial: a child gets around the rules by changing the token of a thread, and DNS goes out through a system service ([ADR-0052](../adr/README.md#adr-0052)). An AppContainer held in the trial, and the boundary suite passes in it with real children. If the suite is not green at the P2 gate, Windows ships later; it never ships unsandboxed ([plan/roadmap.md](../plan/roadmap.md)).

## Boundary tests

| Test             | Asserts                                                                                                                                  | Runs                                                          |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| agentd isolation | agentd cannot open the DB, the keychain, or any socket but its own                                                                       | Every PR and nightly (Linux, Windows); macOS with its backend |
| One layer alone  | What namespaces, Landlock and seccomp each deny without the other two                                                                    | Every PR (Linux, jailed)                                      |
| Socket isolation | MCP server cannot reach agentd's socket                                                                                                  | Every PR and nightly (Linux)                                  |
| Pipe isolation   | No child can connect to the pipe for local clients. The pipe of agentd does not show in the list of pipes, so a child has no name to try | Every PR and nightly (Windows)                                |
| Profile goldens  | Generated profiles match committed goldens; no network for scripts and engined                                                           | Every PR touching `crates/hn-jail/**` (`jail` CI job)         |
| Fail-closed      | Each missing primitive refuses launch                                                                                                    | Per-backend unit tests                                        |
| Taint            | Tainted run cannot egress above clearance                                                                                                | Every PR                                                      |

Decisions: [ADR-0004](../adr/README.md#adr-0004), [ADR-0017](../adr/README.md#adr-0017), [ADR-0018](../adr/README.md#adr-0018), [ADR-0019](../adr/README.md#adr-0019) · Constraints: [C-01](../../CONSTRAINTS.md#c-01), [C-03](../../CONSTRAINTS.md#c-03), [C-04](../../CONSTRAINTS.md#c-04), [C-05](../../CONSTRAINTS.md#c-05), [C-06](../../CONSTRAINTS.md#c-06), [C-07](../../CONSTRAINTS.md#c-07), [C-08](../../CONSTRAINTS.md#c-08), [C-09](../../CONSTRAINTS.md#c-09), [C-25](../../CONSTRAINTS.md#c-25)
