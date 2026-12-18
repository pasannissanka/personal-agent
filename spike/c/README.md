# P0-SPK-c: hn-jail feasibility (Seatbelt, bwrap + Landlock)

Throwaway spike for WS03-P0-01 ([ADR-0003](../../docs/adr/0003-host-typescript-on-bun.md),
[07-sandbox-and-egress](../../docs/architecture/07-sandbox-and-egress.md)). Branch `spike/w1-host-runtime`, never
merged. `crates/hn-jail` is untouched.

## What it does

`src/main.rs` is one Rust binary with four roles: a tiny `serve` proxy (answers "pong"), a `launch`er, a Linux
`stage2`, and the `probe` child.

- **macOS:** `sandbox-exec -p` with a deny-default profile. Variant a (used for the result): reads of the child binary
  and system paths only, `file-map-executable` for the same, outbound network only to the proxy's socket path. Variants
  b (adds process-info and preference reads) and c (all reads except `$HOME`) were compared and also pass.
- **Linux:** a primitive check (`bwrap --unshare-all ... true`), then `bwrap --unshare-all --clearenv` with read-only
  `/usr`, a private `/tmp`, no home, and only the proxy socket's directory bound in. Inside, `stage2` applies a Landlock
  ABI 4 ruleset as a hard requirement (filesystem rules, and no TCP rules so every TCP bind and connect is denied),
  then execs the child.
- **Fail closed (C-07):** any missing primitive prints `{"refused": true, ...}` and exits 70 without starting the child.
- `run.sh` (CI only, it writes a canary into `~/.ssh`): an unjailed baseline, the jailed run, then a fail-closed run.

## Results

CI run: https://github.com/pasannissanka/personal-agent/actions/runs/50228758562 (both OSes green).

| Environment                                                               | Outcome                                                                                     |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Ubuntu 24.04 as shipped (kernel 7.0, bwrap 0.9.0)                         | **refused**: bwrap cannot create user namespaces, `apparmor_restrict_unprivileged_userns=1` |
| Ubuntu 24.04 + AppArmor profile for bwrap                                 | **pass**: only the proxy socket reachable                                                   |
| Ubuntu 24.04, Landlock syscall blocked (seccomp ENOSYS via `systemd-run`) | **refused**: `Landlock V4 unavailable`                                                      |
| macOS 15, Seatbelt variant a                                              | **pass**: only the proxy socket reachable                                                   |
| macOS 15, malformed profile                                               | **refused**: exit 70 (sandbox-exec syntax error, status 65)                                 |

What the probe child tried, with the unjailed baseline allowing every item:

| Probe                                   | macOS jailed             | Linux jailed                      |
| --------------------------------------- | ------------------------ | --------------------------------- |
| read `~/.ssh/hn_spike_canary`           | denied (EPERM, Seatbelt) | denied (ENOENT: home not mounted) |
| list home, write a file in home         | denied (EPERM)           | denied (ENOENT)                   |
| connect to the proxy's Unix socket      | **allowed** ("pong")     | **allowed** ("pong")              |
| connect to a decoy Unix socket          | denied (EPERM)           | denied (ENOENT: not mounted)      |
| TCP to a 127.0.0.1 listener             | denied (EPERM)           | denied (EACCES, Landlock)         |
| TCP to 1.1.1.1:443                      | denied (EPERM)           | denied (EACCES, Landlock)         |
| DNS lookup                              | denied                   | denied                            |
| read a secret env var set in the parent | absent (env cleared)     | absent (`--clearenv`)             |

**Claim as tested:** the child cannot read `~/.ssh` and cannot connect to another pathname Unix socket, TCP on
loopback or the internet, or DNS. UDP, abstract Unix sockets, raw and netlink sockets, socket creation and binding in
`/tmp` were not probed (see review). On Linux, home and the decoy are denied by the mount namespace, so the Landlock
filesystem rules were not exercised on their own; only Landlock's TCP denial is shown directly.

**Ubuntu 24.04 AppArmor caveat (R-noted for ADR-0003):** GitHub's Ubuntu 24.04 runners ship
`kernel.apparmor_restrict_unprivileged_userns=1`, which blocks bwrap's user namespaces unless an AppArmor profile grants
`userns`. hn-jail refuses there, as C-07 requires. Doctor must offer a fix (see P1 item 6).

## Sandbox review

`sandbox-reviewer` verdict: **CONCERNS** (no BLOCK; spike is never merged). Fail-closed is evidenced and no fail-open
path was found. Concerns: the socket claim was broader than the probes (now scoped above); only TCP is
Landlock-enforced on Linux and there is no seccomp layer although doc 07 specifies one; the Landlock fs rules were not
tested on their own; binding the whole proxy directory would let a child reach any socket in it (C-09).

## Must carry into P1 hn-jail

1. Hand the child a pre-connected socketpair fd instead of a pathname socket: identity is the fd (C-09), no directory
   bind, and Seatbelt can deny all network-outbound.
2. Add seccomp on Linux (`socket()` limited to AF_UNIX plus a deny list), as doc 07 requires. Choose the Landlock ABI
   floor deliberately (ABI 6 adds abstract-socket and signal scoping) after checking the Pi/arm64 kernel.
3. Report jail status on a launcher-owned channel (a status fd, or a typed exit before exec), never through the child's
   stdout or a shared exit code. Map every error to a typed refusal, with no panics.
4. Profiles are fixed data chosen by hostd policy, with golden tests (C-08). No env var may select or loosen a profile.
   Start from variant a and narrow it, including a scoped `file-read-metadata` (the global grant lets a child stat
   `~/.ssh/id_*`).
5. Test each layer on its own (Landlock-only and namespace-only negatives) and add UDP, abstract, raw/netlink, bind,
   exec and `/tmp` probes. One "missing primitive refuses launch" test per primitive: bwrap missing, userns blocked,
   Landlock below the floor, Landlock partially enforced, sandbox-exec missing, profile error.
6. Doctor's userns fix is a narrow AppArmor profile on the hn-jail/bwrap path that moves the child into a restricted
   profile (like Ubuntu's `bwrap-userns-restrict`), not `flags=(unconfined)`, which grants userns to every bwrap user.
7. Re-run the probes with real children (Bun agentd, a stdio MCP server) on arm64/Pi and macOS. A tiny static Rust
   child passing does not show a real runtime gets the same profile.

Known spike leftovers: the macOS fail-closed reason contains a raw tab from sandbox-exec, so that line is not strict
JSON; macOS denial-log windows overlap between variants, so the probe JSON is the authoritative evidence.
