# hn-jail

Binary the host launcher spawns to jail children (agentd, MCP stdio servers, skill scripts, engined). Per-OS backends behind cfg(target_os).

Status: the Linux backend works (WS03-P1-02), and the Windows backend starts and confines a child (WS03-P2-03), but hostd's launcher does not use it before WS03-P2-04. On macOS the binary refuses to start a child. See AGENTS.md.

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

## Windows

The command line, the status line and the items are those of Linux. The child runs in an AppContainer of its own without capabilities, inside a job object ([ADR-0052](../../docs/adr/0052-jail-windows-children-in-an-appcontainer.md)). hn-jail starts it suspended, asks Windows whether it is in both with every limit, and only then lets it run.

Three more items are required, each exactly once. On Linux the cgroup sets these limits, and the items are refused.

| Item               | Limit                                                                      |
| ------------------ | -------------------------------------------------------------------------- |
| `memory:<bytes>`   | Committed memory of all processes of the child together, in whole pages    |
| `processes:<n>`    | Processes that run at once. hn-jail itself is not counted                  |
| `cpu-rate:<n>`     | Share of all processors together, in hundredths of a percent: 1 to 10000   |

Descriptors have the numbers of Linux. They come in the table that libuv and the C runtimes hand to a new process, so `child_process.spawn` with `stdio` fills it.

| Descriptor | Meaning                                                                                                 |
| ---------- | ------------------------------------------------------------------------------------------------------- |
| 0, 1, 2    | The child's stdio: a pipe or `NUL`, all three. A console, a file or a socket is refused                      |
| 3          | The status line, as on Linux                                                                            |
| 4          | A pipe to hostd in place of the Unix socket. The child gets it as 4 in its own table                     |

Paths have the form `C:\dir\name` and are the real names of the files, in the case and length that Windows reports. `<exe>` is an `.exe`.

- **Files.** While the child runs, `<exe>`, `<self>` and `<tmp>` have an access entry for its AppContainer. hn-jail removes them when it ends. So hostd's user must be allowed to change the access of these files, and none of them may be a file of Windows. The child can run only `<exe>`: nothing in `<self>` or `<tmp>` runs or loads as a library.
- **What every AppContainer can read** stays readable: Windows' own files, and others that are open to "all application packages". It stands in for `linux_read`.
- **What the child can still write to:** a registry key of its AppContainer, which goes when it ends. The folder that belongs to it is deleted before the child starts. `NUL` is open to every child.
- **Environment.** Windows needs `SystemRoot` and `LOCALAPPDATA`, and sets `TEMP` and `TMP` itself. They point into `<tmp>`, or to a place that does not exist when the child has none. No secret can have these names.
- **The end.** hn-jail ends whatever the child left running. It returns the child's exit code, or 71 if it could not remove everything.
- **When hostd dies,** hn-jail ends the child and removes its access, as at any other end. It watches the process that started it.
- **When hn-jail is killed,** its job object ends the child, but the access entries and the AppContainer stay. They name an AppContainer that no child will run in again. The next hn-jail of the same user removes them: the paths are noted in the registry key that Windows keeps for the AppContainer, which its child cannot change.
- **Ways out.** `tests/windows_ways_out.rs` tries 39 of them, each also without the jail, where it must succeed. In the jail 36 fail. The other three are the next point.
- **Two children that work together are not kept apart.** A child chooses the access list of a file or a named object that it makes, so it can open it to every AppContainer, and it can list the names of the AppContainers that run. So two hostile children can share files and memory. Neither gets more than the two have together: no network, and nothing of hostd or the user. hostd must not rely on this jail to keep the data of one hostile child from another.

| Code                                          | Meaning                                                                      |
| --------------------------------------------- | ---------------------------------------------------------------------------- |
| `no-appcontainer`                             | Windows did not make the AppContainer                                        |
| `no-access-entries`                           | An access entry could not be set                                             |
| `no-job`                                      | A limit is missing, or Windows did not take the job object or one of them    |
| `not-confined`                                | The started child was not in both, or the limits differ. It never ran        |
| `bad-stdio`, `no-host-socket`                 | Descriptor 0, 1 or 2, or 4, is not what the table above asks for             |
| `exec-failed`, `system-error`, and the others | As on Linux                                                                  |
