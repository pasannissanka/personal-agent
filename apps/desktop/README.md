# @hn/desktop

The Tauri desktop app (a client of the node, not the node; no code yet) and the node bundle that it will install.

Zone: client · Workstream: WS10 · Status: the bundle can be built, the app is a stub.

See [AGENTS.md](AGENTS.md) for boundaries and invariants.

`src-tauri` is added in P2 and joins the Cargo workspace then.

## The node bundle

```sh
pnpm --filter @hn/desktop bundle
```

This builds hostd, `hn`, agentd, hn-jail and engined for the machine that it runs on, into `dist/<version>/` ([ADR-0054](../../docs/adr/README.md#adr-0054)). It is an unsigned test build. On Linux run `sudo crates/engined/install-ortools.sh` once before, and on Windows use Git Bash.

| In the folder   | What                                                                                                                     |
| --------------- | ------------------------------------------------------------------------------------------------------------------------ |
| The programs    | hostd finds the others beside itself                                                                                     |
| `lib/`          | Linux only: OR-Tools for engined. Elsewhere engined is the skeleton, and `solver` in the manifest says so                |
| `licences/`     | The licence texts of all that is shipped, with an index. A part without a text stops the build                           |
| `manifest.json` | Version, target, solver, and the SHA-256 of every file. The same commit gives the same list of files, not the same bytes |

- On Linux, `sudo service/linux/install.sh dist/<version>` installs it with a systemd user unit and an AppArmor profile: [the service on Linux](../../docs/ops/linux-service.md).
- llama-server is not in the bundle: hostd uses your own model server.
- In its jail engined can read only itself and `/usr/lib`. `solve` therefore works from an installed bundle under `/usr/lib/homenode`, or on a machine that has the OR-Tools of `install-ortools.sh`.
- `HN_BUNDLE=$PWD/dist/<version> pnpm test` also starts the bundle from an empty folder. With `HN_TEST_CGROUP` an agent answers from the real jail.
- Before a release, a person has to check the licences: Bun links JavaScriptCore (LGPL-2), and OR-Tools brings libraries under the EPL-2.0. `bundle/licences/bun.txt` is what Bun itself states about the libraries inside it.
