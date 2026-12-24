# @hn/agentd

agentd: the jailed agent runtime process. Runs the loop, talks to hostd over one socket; src/import is the v1.1 jailed skill import worker.

Zone: runtime · Workstream: WS04 · Status: serves its socket and has loop v0. `main.ts` still refuses every run: the host does not send an agent's prompt, tools and model routing yet.

## Start and stop

hostd starts agentd through `hn-jail`, with its only socket as descriptor 4 and no stdio. `pnpm --filter @hn/agentd build`
writes the binary to `dist/agentd`. It refuses to start (exit code 78, one line on stderr) with:

| Code                    | Reason                                                                                |
| ----------------------- | ------------------------------------------------------------------------------------- |
| `agentd.unjailed`       | Not in a jail, and `HN_DEV_UNJAILED` is not `1` (C-07)                                |
| `agentd.unjailed_in_ci` | `HN_DEV_UNJAILED=1` while `CI` is set (C-07)                                          |
| `agentd.secret_in_env`  | A variable looks like a secret; the line gives its name, never its value (C-01, C-21) |
| `host.closed`           | Descriptor 4 is not a socket, as with `pnpm dev`, where no host starts it yet         |

It exits with 0 when the host closes the socket and with 70 when the host breaks the frame contract or an event handler fails. A frame may have at
most 32 MiB, counted before it is parsed.

See [AGENTS.md](AGENTS.md) for boundaries and invariants.
