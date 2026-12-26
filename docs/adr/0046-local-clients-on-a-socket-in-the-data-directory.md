---
id: ADR-0046
title: Serve local clients on a socket in the data directory
status: Accepted
date: 2026-12-25
deciders: [maintainer]
source: WS01-P2-01
supersedes: []
constraints: [C-01, C-03, C-04, C-07, C-09, C-13, C-19, C-26]
tags: [ipc, cli, desktop, security]
decision: A local client reaches hostd over a Unix socket in the private data directory, or a named pipe on Windows, and whoever can open it is the user.
---

# ADR-0046: Serve local clients on a socket in the data directory

## Context

Each `hn` command opens the node itself, so nothing can talk to a running `hostd`. The CLI, the tray and the desktop UI need one way in, on Linux, macOS and Windows. That way in can approve actions, so no jailed child may reach it. Children run as the same OS user as `hostd` on Linux (ADR-0041), so the user ID of a caller does not tell a client from a child. Bun has no call for peer credentials either.

## Decision

`hostd` listens on one local endpoint per data directory, and the operating system decides who can open it. Whoever can open it is the user.

**Endpoint**

- **Linux and macOS:** the Unix socket `<data directory>/local/hostd.sock`. `local/` has mode 0700 and the socket 0600. `hostd` checks the owner and mode of `local/` and that nobody else can write to the data directory. It does not serve when they are wrong, for example on a Windows drive in WSL. It holds the lock of the data directory first, so a socket file that it finds is a leftover, and it removes it. A path too long for a socket (104 bytes on macOS, 108 on Linux) is an error that names `HN_DATA_DIR`.
- **Windows:** a named pipe with 128 random bits in its name, new at every start and written to `<data directory>\local\pipe`. Nobody can create the pipe before `hostd` does, because the name is not known until then. The default access list of a pipe lets only its owner, administrators and the system write; everyone else can at most open it for reading. `hostd` therefore sends nothing before a valid `hello`. It must run as the user's own account.
- **The client knows `hostd`, too.** At every start `hostd` writes a new random `local/key`, and its `welcome` repeats it. The client sends nothing but `hello` before it has seen that key. This matters on Windows: after a crash another account can create a pipe with the old name, but it cannot read the key.
- **Docker:** the client is `hn` inside the container. The socket is not shared with the machine.
- The desktop UI does not open the endpoint. The Tauri shell does, and passes messages on.

**Why no child reaches it**

- **Linux:** the jail shows a child only its own directories and the system's, so there is no path to connect to. That is the only lock there. `hostd` therefore refuses a data directory inside a path that a jail profile shows, such as `/usr/lib`. A socket with a path has no abstract name that a network namespace would have to hide.
- **macOS:** no child starts yet (C-07). The Seatbelt profile will have no rule for sockets, so a child will not be able to connect to any.
- **Windows:** no child starts yet (C-07). Later ones run as the sandbox user, who cannot write to the pipe. The Windows jail trial must prove it.
- `HN_DEV_UNJAILED=1` gives this up, like the rest of the jail. The boundary suite must show the refusal, with an unjailed control that connects (WS09-P2-01).
- The two contracts share no request and no event. A local message has no run handle, and `hostd` never reads one from a child's socket.

**Why this is no egress (C-03):** the endpoint only accepts connections, has no internet address and leads to a program of the same user on the same machine. Data that it hands out has not left the node (C-04). What that program does with it is the user's business, as with a file they open. The listening and the connecting code may use a socket module only in `apps/host/src/transport`, and only with a path, never with a host or port. One exception stays on Windows: a pipe can be opened over file sharing, by the same account or an administrator, when they know its name. Bun has no option to refuse that.

**What a client may do that agentd may not:** ask a question, stop a run, decide an approval, list all memory, promote or discard it, read the status and stop `hostd`. A client still cannot call a tool, widen a run, read a secret, approve more than one call at a time, or have a money action done (C-13).

**Contract:** newline-delimited JSON-RPC, as for `agentd`, in the specs `local-request`, `local-response` and `local-event`. Protocol errors use `ipc-error`.

- The first message is `hello` with the client's version. A client with another major version gets `unsupported_version` with the version of `hostd`, and the connection closes. The shapes of `hello` and of that refusal never change, in any version.
- Every change that a peer of the same major version would refuse needs a new minor version, and each side sends only what the lower minor version of the two knows. Everything else that breaks needs a new major version.
- `ask` says whether the user typed the text. Only then is it trusted (C-19). Any other text, such as a file, counts as untrusted and as `local_only`, so it reaches no cloud model (C-04). The connection that asked gets the run's events, and so does the one that decided an approval of it.
- A client that goes away does not stop its run; `run.cancel` does. A run ID in this contract is always that of the question, also when a subagent waits.
- Lists come in pages. A client's message is at most 1 MiB. Whoever breaks the protocol, or reads too slowly, loses only its own connection.
- Text of a run comes from a model. Clients show it as plain text, without control characters.

**Without a running hostd**, `hn ask` says how to start it. It does not open the node itself any more. `hn replay` still does, and needs `hostd` stopped.

## Options considered

| Option                                 | Pros                                         | Cons                                                                                            | Why not                                                         |
| -------------------------------------- | -------------------------------------------- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| Socket in the data directory (chosen)  | The OS checks access; works on three systems | Windows needs its own rules                                                                     | —                                                               |
| HTTP on 127.0.0.1 with a token         | Any client can use it, a browser too         | Every user, program and web page of the machine can try the port; the token must be kept safe   | More to attack, and it looks like egress to every check we have |
| Socket in `$XDG_RUNTIME_DIR`           | Short path, removed at logout                | Not on macOS or Windows, often missing in containers; two data directories would need two names | A second place to find and protect                              |
| A key that the client must send        | A second lock                                | It would lie in the same directory, so whoever passes the first lock has the second key         | Adds a secret, not protection                                   |
| `hn ask` opens the node when none runs | Works without a service                      | Two paths to keep equal; on Linux a plain terminal has no cgroup for children (ADR-0041)        | Mostly fails where it would help, and an approval gets stuck    |

## Consequences

- **Easier:** CLI, tray and desktop UI use one contract, and `hostd` stays the only process that opens the database.
- **Harder:** the user must start `hostd` first, until the service comes (step A3).
- **Debt accepted:** any program that runs as the user, outside a jail, can approve actions. It could already read the user's files and key files. On Windows, the same account can come in from another machine. An answer that nobody was connected for cannot be fetched again; a later minor version can add that.
- **Follow-up:** WS09-P2-01 builds the endpoint. It also needs `CONSTRAINTS.md` (the C-03 rule names the modules that may use sockets) and the threat model, which has no boundary for local clients yet. Neither is in that card's paths. It must also test the refused data directory, the key and the class of untyped text, and check on Windows that Bun creates the pipe with the default access list and whether remote clients can be refused. WS02-P2-01 and WS02-P2-02 use the contract.

## Revisit when

`hostd` has to run as another account than the user, a client on another machine needs the same contract, or the Windows jail trial shows that a sandbox user can use the pipe.

## Links

[01-trust-zones-and-processes](../architecture/01-trust-zones-and-processes.md) · [11-contracts](../architecture/11-contracts.md) · [ADR-0017](0017-os-sandboxing-via-hn-jail.md) · [ADR-0019](0019-run-scoped-capability-handles.md) · [ADR-0041](0041-jail-and-cgroup-instead-of-os-user.md) · [Named pipe defaults](https://learn.microsoft.com/windows/win32/api/namedpipeapi/nf-namedpipeapi-createnamedpipew)
