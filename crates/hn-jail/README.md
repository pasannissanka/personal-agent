# hn-jail

Binary the host launcher spawns to jail children (agentd, MCP stdio servers, skill scripts, engined). Per-OS backends behind cfg(target_os).

Status: the Linux backend works (WS03-P1-02). On macOS and Windows the binary refuses to start a child. See AGENTS.md.

## How the launcher calls it (Linux)

```
hn-jail run <profile> <exe> <self> <tmp> <home> [<item>...] -- <child arguments>
```

The paths are absolute and contain no symlinks. `<home>` is only checked: no child path may be it or contain it.

An item takes a grant of the profile away, or names a secret. None adds a grant. An unknown or repeated one is refused.

| Item            | Effect                                                                                           |
| --------------- | ------------------------------------------------------------------------------------------------ |
| `no-self`       | The child cannot read `<self>`; its binary stays readable                                        |
| `no-tmp`        | The child has no `<tmp>` and no `TMPDIR`                                                         |
| `read-only-tmp` | The child can only read `<tmp>`, and has no `TMPDIR`                                             |
| `no-network`    | The child gets no host socket; descriptor 4 is not needed                                        |
| `secret:NAME`   | The child gets `NAME` with the value of hn-jail's own variable `HN_SECRET_NAME`. Only `mcp-stdio` |

A secret's value is never on a command line, which every user of the machine can read.

| Descriptor | Direction | Meaning                                                                                   |
| ---------- | --------- | ----------------------------------------------------------------------------------------- |
| 0, 1, 2    |           | The child's stdio. In place of a socket the child gets a pipe, and hn-jail copies between the two |
| 3          | out       | Exactly one status line, then end of file. The child never has it                         |
| 4          | both      | The child's connected Unix socket to hostd, for a `host-socket` profile. The child gets it as 4 |
| 5          | out       | The `cgroup.procs` of the child's cgroup, open for writing. hn-jail joins it before it starts anything. The child never has it |

hn-jail closes every other descriptor. The status line is one of:

```json
{"status":"started"}
{"status":"refused","code":"userns-blocked","reason":"..."}
```

No line at all means that the launch failed. Read the line and not the exit code: a child may exit with 70 too.

| Code                                                                   | Meaning                                           |
| ---------------------------------------------------------------------- | ------------------------------------------------- |
| `bwrap-missing`, `bwrap-failed`                                        | bubblewrap is not at `/usr/bin/bwrap`, or stopped |
| `userns-blocked`                                                       | No user namespaces; the reason names the fix      |
| `landlock-unavailable`, `landlock-too-old`                             | The kernel has no Landlock, or an ABI below 4     |
| `landlock-partial`, `landlock-failed`, `seccomp-failed`                | A restriction was not applied in full             |
| `bad-request`, `bad-profile`, `bad-path`, `no-host-socket`             | The launcher asked for something not allowed      |
| `no-cgroup`                                                            | Descriptor 5 is no cgroup v2 file, or joining failed |
| `exec-failed`, `system-error`                                          | The child could not be executed, or an OS error   |
| `dev-unjailed-in-ci`                                                   | `HN_DEV_UNJAILED` is set and `CI=true`            |

hn-jail waits for the child and returns its exit code. Killing hn-jail kills a started child, and the kernel kills hn-jail when the thread that started it ends. If it is killed during the launch, a jailed child may be left without an owner, so the launcher also closes its end of the socket and kills what is left through a cgroup. A process group is not enough: a started child is in a session of its own.

## What the launcher must do itself

- Call only `run`. `inner` is hn-jail's own second step and refuses to run outside bubblewrap.
- Give hn-jail sockets, pipes or `/dev/null` as stdio, never a terminal or another descriptor of hostd: all but sockets pass through unchecked. Each socket must be a different one.
- Read a socket's output to its end, or kill the group: until then hn-jail does not end, even if the child has.
- Allow for hn-jail's and bubblewrap's own processes and threads in `pids.max`: five with a socket as stdin and stdout.
- Make the cgroup, check that it is one, and set its limits. hn-jail only joins it.
- Know that the child keeps the OS user that runs hn-jail (ADR-0041).
