# @hn/desktop

The Tauri desktop app (a client of the node, not the node), the node bundle, and the installers that hold both.

Zone: client · Workstream: WS10 · Status: the bundle and unsigned installers can be built, the app shows a tray icon and the page of `apps/client`, and its menu shows and controls hostd.

See [AGENTS.md](AGENTS.md) for boundaries and invariants.

## The app

```sh
pnpm --filter @hn/client build            # the page, which becomes a part of the program
cargo run -p hn-desktop --features app
```

An icon in the tray with a menu, and a window with the page of [apps/client](../client/README.md). Quitting it never stops the node: what an agent does then goes on.

- Linux needs `libwebkit2gtk-4.1-dev` to build. The feature `app` is off by default, so all other Rust checks work without it.
- The icon uses the StatusNotifier protocol. KDE shows it. GNOME needs the AppIndicator extension, which Ubuntu has on. Without a tray, start the app again to open its window.
- Closing the window leaves the app in the tray. Without a session bus there is neither a tray nor a second start to bring the window back, so the app then ends with its window.
- Only one instance runs for each user. A second start opens the window of the first.
- The page has one script file of its own. The window runs no other script, and opens no other address, no second window and no download. The web view has no network: its proxy does not exist, or on Windows it finds no name and no address. `tests/page.rs` tries all of this in the real web view.
- The app gives the page two commands: `hostd`, and `open_setup`, which shows the [window for the setup](#the-window-for-the-setup). The About window has none. See [the page and hostd](#the-page-and-hostd).

### The menu

| Entry                 | What it does                                                                                                                                      |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| The first four        | Whether hostd runs and its version, whether agents can start, what is left of the budget, and what waits for you. They follow within some seconds |
| Start                 | Starts the service `homenode`, when no hostd is there                                                                                             |
| Stop                  | Asks first, always: hostd does not tell whether an agent works. Then ends the hostd that the menu shows, also one that you started in a terminal  |
| Stop the service      | The same entry, when the app sees no hostd but the service runs, for example with another data directory                                          |
| Start with my session | Whether the service starts at login. It changes nothing now                                                                                       |
| Updates               | Off in every build until there is a key to check them with. See [below](#updates)                                                                 |

- The menu approves nothing. It names the command that shows the whole call, such as `hn approvals` (C-13).
- An entry that cannot work is grey and says why. Start and the session need the [service on Linux](../../docs/ops/linux-service.md) or the [task on Windows](../../docs/ops/windows-service.md).

### How it talks to hostd

`src-tauri/src/hostd` is a client of the local endpoint ([ADR-0046](../../docs/adr/README.md#adr-0046)): status, stop, and the lists of open approvals and questions. The app asks for the status and the lists every 5 seconds, shows them in the menu, and writes each new state to its log. The page has another connection.

| In the log                                          | What it means                                                                          |
| --------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `node.running`                                      | hostd has shown its key and answers                                                    |
| `node.not_running`                                  | Nobody listens                                                                         |
| `node.starting`                                     | A hostd has the data directory but does not listen: it starts, or it is about to end   |
| `node.too_old`, `node.too_new`                      | hostd speaks a version of the contract that this app cannot use                        |
| `node.wrong_key`                                    | What answers is not the hostd of this data directory. It has heard nothing but `hello` |
| `node.unsafe_directory`                             | Another user could have changed the data directory (Linux and macOS)                   |
| `node.no_answer`, `node.bad_answer`, `node.refused` | It took too long, broke the contract, or said no                                       |

It looks in `HN_DATA_DIR`, or in `.homenode` in your home. To test it with a real hostd:

```sh
pnpm --filter @hn/host build
HN_HOSTD=$PWD/apps/host/dist/hostd cargo test -p hn-desktop --test hostd -- --ignored
```

#### The page and hostd

`src-tauri/src/hostd/bridge.rs` connects once the page listens, and again every 2 seconds while hostd is away. The page can ask for `status`, `ask`, `run.cancel`, `approval.list`, `approval.decide`, `question.list`, `question.answer`, `conversation.list`, `conversation.read`, `conversation.delete`, `surface.read`, `memory.list`, `memory.promote`, `memory.discard` and `object.list`. For another request, change that list, its test and the [threat model](../../docs/security/threat-model.md) (TB10).

- It needs version 1.4 of the contract, and the tray 1.1. So right after an update the tray still works, and the page says that the node has to start again.
- 8 requests can be open, and one of them for a surface, because its answer can have 2 MiB. With 32 open runs the page can ask no new question, but still decide and answer; and a request has 512 KiB and 60 seconds. What does not fit the contract ends the connection.
- The log says the state of this connection too, as `bridge.` and one of the codes above.
- `tests/bridge.rs` uses a false hostd. `tests/window.rs` uses the real one, and also needs a screen: `HN_HOSTD=<path> dbus-run-session -- xvfb-run -a cargo test -p hn-desktop --features app --test window -- --ignored`

#### The window for the setup

Settings opens it. It changes the models, the key and the budgets ([ADR-0055](../../docs/adr/README.md#adr-0055)). It has a page of its own, `setup.html`, and the only right to the command `setup`. `src-tauri/src/hostd/setup.rs` lets `setup.read`, `setup.preview` and `setup.apply` pass, each over a connection of its own, which sends nothing but `hello` until hostd has shown its key. A change has 5 minutes, because hostd first makes a small call to each new server. The main page cannot call the command, and no log or error has a part of a request (C-21). `tests/setup.rs` uses a false hostd, and `tests/window.rs` the real one.

`tests/control.rs` clicks through the menu, on Linux only. Its second test needs the installed service, and refuses to run when yours is on.

### Updates

The updater is built in and **off in every build**, because nobody has made the key yet ([signing keys](../../docs/ops/signing-keys.md#switch-the-updater-on)). Then the app does not even load it. Once it is on, in an app that came from an installer:

- It looks at the start and every 6 hours, over https only. The server sees your IP address, as with any download, and the version and system of the app. Nothing else about you or your node is sent.
- A newer version changes the entry to "Update to …". Nothing is downloaded or installed before you click "Install now" under it.
- The app then checks the signature, and that the signed version is the announced one. It refuses an older version, a file without a signature, and an old signed file that is announced as new.
- On Linux your system asks for the administrator's password. The app itself never asks for a password.
- Only the app starts again. hostd and your agents go on, and hostd takes the new version at its next start.
- No page can start an update or change its settings.

| In the log                    | What it means                                                                                                      |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `update.off`                  | This build does not update itself                                                                                  |
| `update.none`, `update.found` | It has looked                                                                                                      |
| `update.look_failed`          | No answer, or one that it cannot use. It tries again later                                                         |
| `update.install`              | You have clicked                                                                                                   |
| `update.installed`            | Linux only: the new version is there. On Windows the app ends when the setup starts, and the setup starts it again |
| `update.install_failed`       | The update was refused, you cancelled it, or it could not be installed. Click again to try once more               |
| `update.unsafe.…`             | The settings would make updates less safe, so they are off                                                         |
| `update.failed`               | The updater could not be loaded                                                                                    |

## The installers

```sh
pnpm --filter @hn/desktop bundle        # the node, see below
pnpm --filter @hn/desktop installer     # the app and the node in one file, in dist/installers/
```

They are unsigned test builds, and their file name says so. Nothing is published.

| System  | File                                                    | What it does                                                                                                                  |
| ------- | ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Linux   | `home-node_<version>_<arch>_unsigned-test-build.deb`    | `sudo apt install ./<file>`. hostd runs then, and at each login of who installed it. [More](../../docs/ops/linux-service.md)  |
| Windows | `home-node_<version>_x64_unsigned-test-build_setup.exe` | For the current user, without an administrator. hostd runs then, and at each logon. [More](../../docs/ops/windows-service.md) |

- A newer version goes beside the old one, and hostd takes it at its next start. An older one is refused, because it could not open the database.
- Removing it stops hostd and takes the programs away. The data directory stays, and it says where that is.
- `installer/build.sh` packs with Tauri's bundler. `installer/stage.ts` prepares what goes in: it checks the bundle against its manifest and adds the licence texts of the app and of every package in its page.
- The CI job `installers` builds both, and `installed` tests them on new machines, with `installer/linux.test.ts` and `installer/windows.test.ts`. They change the machine, so never set `HN_INSTALLERS` on your own.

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
- On Windows, `service/windows/install.ps1 dist/<version>` installs it for the current user with a task at the logon: [hostd on Windows](../../docs/ops/windows-service.md).
- llama-server is not in the bundle: hostd uses your own model server.
- In its jail engined can read only itself and `/usr/lib`. `solve` therefore works from an installed bundle under `/usr/lib/homenode`, or on a machine that has the OR-Tools of `install-ortools.sh`.
- `HN_BUNDLE=$PWD/dist/<version> pnpm test` also starts the bundle from an empty folder. With `HN_TEST_CGROUP` an agent answers from the real jail.
- Before a release, a person has to check the licences: Bun links JavaScriptCore (LGPL-2), and OR-Tools brings libraries under the EPL-2.0. `bundle/licences/bun.txt` is what Bun itself states about the libraries inside it.
