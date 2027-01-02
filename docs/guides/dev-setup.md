# Dev setup

From a fresh clone to a green `pnpm verify`. Tooling decisions: [ADR-0023](../adr/README.md#adr-0023). Commands:
[AGENTS.md](../../AGENTS.md#commands).

## Prerequisites

| Tool                         | Version source        | Notes                                                                                                                                  |
| ---------------------------- | --------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| [mise](https://mise.jdx.dev) | —                     | installs everything in `mise.toml` (Node 24, pnpm, Bun, lefthook, gitleaks, actionlint, cargo-deny, mprocs)                            |
| rustup                       | `rust-toolchain.toml` | the pinned channel, rustfmt, clippy and the six targets install on first `cargo` call                                                  |
| git                          | —                     | configure `user.name` and `user.email`; commits need a DCO sign-off ([ADR-0030](../adr/README.md#adr-0030))                            |
| C compiler                   | —                     | gcc or clang, plus bash, curl and unzip: builds the host's SQLite once ([ADR-0033](../adr/README.md#adr-0033)). Windows: MinGW-w64 gcc |

Windows: use PowerShell or Git Bash; hooks are `.mjs`, so no POSIX shell is required for Claude Code hooks.

## Steps

```sh
mise install          # toolchain from mise.toml
pnpm install          # workspace deps (catalog versions only; install scripts blocked, C-25)
lefthook install      # pre-commit, commit-msg, prepare-commit-msg (DCO trailer), pre-push
cargo check --workspace
pnpm verify           # the definition of done; must be green before your first change
```

`pnpm verify` on the stubs runs lint, typecheck, the stub tests, dependency-cruiser, `repo-guard all`, the specs
drift check, the docs checks and the Rust checks. If it is red on a clean clone, that is a bug: open an issue.

## Running things

- `pnpm dev` starts the processes in `mprocs.yaml`. Phase-0 stubs log their name and idle.
  hostd keeps its data in `HN_DATA_DIR` (default `~/.homenode`). Without an OS keychain, set `HN_NODE_KEY_PLACE=file` ([ADR-0037](../adr/README.md#adr-0037)). `hn setup` keeps that choice in `settings.json` there.
- `pnpm --filter @hn/<name> test` runs one package's tests; `pnpm verify:fast` covers affected packages.
- The desktop app: `pnpm --filter @hn/client build`, then `cargo run -p hn-desktop --features app` ([what it needs](../../apps/desktop/README.md#the-app)). Build the page again after a change to it. It asks no server for anything, and Expo's telemetry is off.
- `pnpm eval:replay` runs keyless replay evals. Recording (`pnpm eval:record`) needs model keys and is maintainer-only.

## Running hostd with real agents (Linux and WSL)

An agent starts only in its jail ([ADR-0017](../adr/README.md#adr-0017)) and in a cgroup with limits ([ADR-0041](../adr/README.md#adr-0041)).
Without one of them hostd still runs, but starts no agent (C-07). macOS has no jail yet. For Windows itself, see [below](#running-hostd-with-real-agents-windows).

**1. What the machine needs**

| Need                                | Check                                                                                                                         | Fix                                                                                                                   |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Linux 6.7 or later (Landlock ABI 4) | `uname -r`                                                                                                                    | WSL 3.0.5 or later has it: `wsl --update` in Windows, then `wsl --shutdown`. The kernel 5.15 of older ones is too old |
| systemd with a user session         | `systemctl --user is-system-running` prints `running` or `degraded`                                                           | WSL: `systemd=true` under `[boot]` in `/etc/wsl.conf`, then `wsl --shutdown`                                          |
| cgroup v2, delegated to the user    | `cat /sys/fs/cgroup/user.slice/user-$(id -u).slice/user@$(id -u).service/cgroup.controllers` names `cpu`, `memory` and `pids` | a newer systemd, or `Delegate=cpu memory pids` in a drop-in for `user@.service`                                       |
| bubblewrap                          | `/usr/bin/bwrap --version`                                                                                                    | `sudo apt install bubblewrap`                                                                                         |

In WSL, keep the repository and `HN_DATA_DIR` on the Linux disk. hostd does not serve from `/mnt/c`, where files have no owner that it can trust.

**2. Build and install**

```sh
sudo crates/engined/install-ortools.sh   # once; curl and unzip
pnpm --filter @hn/desktop bundle         # prints the folder of the version
sudo apps/desktop/service/linux/install.sh apps/desktop/dist/0.0.0
systemctl --user daemon-reload
```

The script puts the version under `/usr/lib/homenode`, the unit `homenode` for systemd, and the command `hn` into `/usr/local/bin`. It starts nothing.
Where AppArmor is on, as on Ubuntu, it also loads a profile that lets this `hn-jail` make the namespaces that the jail needs, and no ordinary call of bubblewrap. All of it belongs to root,
because the profile trusts the path. It refuses when the package `home-node` is installed. `install.sh --remove` takes it away again, but no data. After a change to the code, do step 2 again and restart the service.

**3. Choose the models.** With hostd stopped, and with the same `HN_DATA_DIR` (default `~/.homenode`) as hostd. Without an OS keychain, as in WSL, put `HN_NODE_KEY_PLACE=file` before it the first time:

```sh
hn setup
```

It asks for a model server on this machine, such as `llama-server`, or for a cloud provider with its address, models, prices, budgets for 8 hours
and for a week ([ADR-0047](../adr/README.md#adr-0047)), and key. Without both budgets paid calls stay off. It shows what the new setup does, asks before it
replaces another one, and makes one small call to each server. Only when they answer does it store the setup: in `model-routing.json`, `model-providers.json` and
`settings.json`, all of them or none. The key is not shown and goes to the vault, never into a file or an argument (C-21).
In a script, give the answers as lines on stdin, in the order of the questions. A wrong answer then ends it.

It works while hostd runs, too: hostd makes the change, checks only what is new, and uses it at once ([ADR-0055](../adr/README.md#adr-0055)). A question that is being answered
ends with the setup that it began with, or stops at a lower budget; one that waits for you goes on with the new setup. What you change by hand in the files
counts from the next start, or from the next change. A tier's stricter `maxDataClass` and jobs of your own stay after a change (a job that is just like the shipped one follows the tiers that are set up), and a key serves only the address that you gave it for.
A file `setup-change.json` is a change that is not finished; hostd finishes it at its next start.

Without a terminal, use the desktop app, once hostd runs (step 4): under Settings, "Set up models and budgets" opens a small window for it. It asks for the same,
shows which data goes to which model and what it may cost before you agree, and makes the same small call. You type the key there, and no window shows it again.

**4. Start hostd**, now and at each login:

```sh
systemctl --user enable --now homenode
systemctl --user restart homenode          # or stop
journalctl --user -u homenode -f           # what hostd says
```

The desktop app does the same from its tray menu: Start, Stop, and Start with my session ([how to build it](../../apps/desktop/README.md#the-app)).
It shows and controls the hostd of `HN_DATA_DIR`, or of `~/.homenode`. If the service has another data directory, start the app with the same variable.

It ends at the logout. In WSL it ends when WSL stops, some time after the last terminal is closed. For another data directory, for running without a login
and for what a failure means, see [the service on Linux](../ops/linux-service.md).

Without `hn setup` it starts too, but answers no question; `hn status` says so.

`settings.json` in the data directory has two settings, both optional. The variables win over it. hostd refuses the file when it has any
other setting or a wrong value, so it cannot name another `hn-jail`, `agentd` or `engined` (C-07), and it is no place for a secret (C-21).
Only a hostd that runs from the checkout (`bun apps/host/src/main.ts`) takes other programs, from `HN_JAIL_BIN`, `HN_AGENTD_BIN` and `HN_ENGINED_BIN`. A built one starts those in its own folder, and does not start while one of these variables is set.

Bun has variables of its own, such as `BUN_OPTIONS` and `BUN_BE_BUN`, that make a program built with it run other code. The installed service, `hn` and the container remove all whose name begins with `BUN_` before hostd starts. A hostd from the checkout takes them as usual. So does a built `hostd` that you start by its path ([threat model](../security/threat-model.md#residual-risks)).

| Setting           | Variable            | Value                                                                            |
| ----------------- | ------------------- | -------------------------------------------------------------------------------- |
| `llamaServerPort` | `HN_LLAMA_PORT`     | port of the model server on this machine                                         |
| `nodeKeyPlace`    | `HN_NODE_KEY_PLACE` | `keychain` (default) or `file`: where a new node key goes; an existing one stays |

`hn` without arguments runs hostd in the terminal, but without a cgroup it starts no agent. SIGTERM and Ctrl+C end hostd in order.
Its exit codes: 0 stopped, 78 a wrong setting or a data directory that it cannot use, where starting again does not help, 2 a wrong command line, and anything else a failure or a crash.

**5. Use it** from another terminal, with the same `HN_DATA_DIR`:

```sh
hn status          # does it run, with which models, can agents start, what is left of the budget?
hn ask "gym is at 15:30 on weekdays"
```

`hn ask` prints each step of the run to stderr and the answer to stdout. Ctrl+C cancels the run. `hn ask --continue <text>` goes on with the last conversation; without it each question starts fresh. `hn replay` needs hostd stopped.
Your conversations stay until you delete them:

```sh
hn conversations              # each with its id, the time of its latest question and its first question
hn conversations show <id>    # its questions and answers
hn conversations delete <id>  # asks first
```

A deleted conversation is never shown or sent to a model again. Its text stays in the event log of this node, and saved notes stay.

For paid models, `hn status` shows what is spent and left of the 8-hour window and of the week, and when each resets, in your time zone.
A window opens with the first paid call. Without a budget for both, it says that paid calls are off.

The window of the desktop app does the same under Ask: it shows which agent works and for how long, takes your answers to its questions, and goes on with the last conversation until you choose New conversation. Approvals there shows what `hn approvals` shows, with a yes and a no for each call.

**6. Approvals and memory.** A call that needs your approval pauses its run, also over a restart of hostd:

```sh
hn approvals            # what waits: tool, agent, risk, reason and arguments
hn approve <id>         # or reject <id>; the run goes on and its answer is shown
hn memory               # the notes of the agents, with their owner and data class
hn memory promote <id>  # let the agents use a candidate; discard <id> deletes a note
```

A character that a terminal would hide or act on is shown as its code, such as `\u202e`. Nothing approves more than one
call (C-13). When no agent can start after a decision, hostd keeps the decision: give it again, or restart hostd. A change to
your records (`propose`) asks every time, and shows each new and old value. Your own rules can make other tools ask too.

An agent whose tools include `ask_user` can also ask you something. `hn ask` shows the question, with the number of each
choice, and waits for your answer. The main agent does this when a detail is missing. When nobody types there, the question stays open:

```sh
hn questions              # what agents ask you; hn status shows how many
hn answer <id> <text>     # or the number of a choice; the run goes on and its answer is shown
```

An answer approves nothing: a call that needs your approval still asks for it. Never answer with a password or a code.

**7. Rules.** A rule makes calls ask you first, or refuses them. From the next call on, an agent that wants to use its memory waits for you:

```sh
hn rules add ask-memory ask memory       # then `hn ask` stops at the first note, and step 6 goes on
hn rules add no-web deny 'mcp__web__*'   # quote a name with a star, else the shell reads it
hn rules add careful ask --risk draft,reversible   # by risk class, for every tool
hn rules                                 # all rules in force
hn rules remove ask-memory
```

`hn` shows which calls get a stricter or a looser answer. Before it replaces or removes a rule it asks, and anything but `y` or `yes` changes nothing.
The strictest rule wins, and no rule loosens a default (C-12). So `hn rules` has no `allow`. An agent has no way to change a rule.

**8. Your own agents.** An agent is one JSON file. Save this one as `shorten.json`:

```json
{
  "kind": "agent",
  "id": "shorten",
  "version": "1.0.0",
  "body": {
    "description": "Shortens a text.",
    "prompt": "Shorten the text you get. Keep names, dates and numbers.",
    "promptClass": "shareable",
    "mode": "worker",
    "model": "small",
    "tools": [],
    "disallowedTools": [],
    "dataClearance": "pseudonymizable",
    "riskCeiling": "read",
    "maxTurns": 2,
    "maxBudget": 0.05
  }
}
```

```sh
hn agents add shorten.json    # shows the prompt and what the agent may do, then asks
hn agents                     # all agents in force
hn agents remove shorten
```

To change an agent, give the file a new `version` and add it again: `hn` shows what differs. The spec of `body` is `specs/dist/agent-definition.schema.json`.
`promptClass` says who may read the prompt, and the description, which the main agent sees too. With `local_only`, no cloud model may, and the shipped routing has no model for such a run (C-04).
An id that an agent of someone else has is taken, and your agent cannot list `run_subagent` (C-11). When an update of Home Node brings an agent with your id, yours goes out of force.

**9. A day planner.** The reference pack has an agent that plans around shifts. No build of Home Node brings it: you add it yourself.

```sh
hn agents add specs/fixtures/packs/day-planner.agent.json
hn ask "Add a shift on 2 March 2026 from 09:00 to 15:00, and two tasks: water the plants, 30 minutes, and sort the papers, 60 minutes. My offset is +01:00."
hn approve <id>    # the records are written only now
hn ask "Plan my open tasks on 2 March 2026 between 08:00 and 18:00, offset +01:00."
hn approve <id>    # the times come from engined, not from the model
hn ask "What is planned for 2 March 2026?"
```

Without a date and an offset, an agent takes today and the time zone of your machine. `llama-server` needs a context of at least 16,384 tokens
for this (`-c 16384`), because the tools alone take about 6,000. `pnpm specs:gen` writes the JSON file from the pack, so change the pack and not the file.

**10. The same in the window of the app.** Steps 1, 2 and 4 give you a hostd, and the app can set up its model (step 3). The window cannot add an agent yet, so step 9's first line, `hn agents add …`, stays in the terminal. Then:

1. Open the app ([how to build it](../../apps/desktop/README.md#the-app)). Today says that nothing is planned. When it says that your node is not running, choose Start in the menu of the tray.
2. Under Ask, write your shifts and what you have to do: "I work today from 9 to 15 and tomorrow from 14 to 22. I have to water the plants, 30 minutes, and sort the papers, an hour."
3. The answer says that it waits for you. Approvals shows each record with its values. Choose Yes when they are right; nothing is stored before. After a No, tell Ask what to change.
4. Ask "Plan my days around my shifts". The day planner reads the shifts and tasks, and engined finds the times. The plan waits under Approvals too.
5. After your Yes, Today shows the blocks of today between your shifts. A block shows its kind, such as "task", and not yet the name of the task. Tomorrow's blocks show tomorrow.

`apps/desktop/src-tauri/tests/path.rs` does all of this with the installed service and a script for a model (`e2e/src/plan-my-days.ts`). After step 2 and `pnpm --filter @hn/client build`, with your own service stopped and not enabled:

```sh
bash e2e/plan-my-days.sh    # needs xvfb and dbus-run-session; uses a data directory of its own
```

| `agents: cannot start here (…)` | Meaning                                               |
| ------------------------------- | ----------------------------------------------------- |
| `launcher.no_limits`            | hostd has no cgroup of its own: start it as in step 4 |
| `jail.userns_blocked`           | the AppArmor profile is missing: do step 2 again      |
| another `jail.` code            | the jail lacks something; the output of hostd says it |

The tests in the real jail use the `hn-jail` of the checkout, which our profile does not cover. On Ubuntu they need the wider profile that comes with AppArmor:

```sh
sudo apt install apparmor-profiles
sudo install -m 644 /usr/share/apparmor/extra-profiles/bwrap-userns-restrict /etc/apparmor.d/
sudo apparmor_parser -r /etc/apparmor.d/bwrap-userns-restrict
```

## Running hostd with real agents (Windows)

On Windows 11 or Windows Server 2025 the jail is an AppContainer ([ADR-0052](../adr/README.md#adr-0052)) and needs nothing to be installed. engined is the simple planner there. Build in Git Bash:

```sh
pnpm --filter @hn/desktop bundle
cargo build --release --locked -p hn-starter
```

Then in PowerShell, as yourself and not as an administrator:

```powershell
powershell -ExecutionPolicy Bypass -File apps\desktop\service\windows\install.ps1 apps\desktop\dist\0.0.0
Set-Alias hn "$env:LOCALAPPDATA\Programs\Home Node\hn.exe"
hn setup                                         # choose the models
Start-ScheduledTask "Home Node $env:USERNAME"    # from now on it starts at each logon
hn status
```

`hn stop` ends hostd. Do that before you install another build of the same version. `-Start` also starts hostd after the first install. `install.ps1 -Remove` takes the programs and the task away, but not your data. The log and what a failure means: [hostd on Windows](../ops/windows-service.md).
Steps 5 to 10 above work in the same way; the test at the end of step 10 is for Linux only.

## engined with CP-SAT (Linux)

The default build of engined is a simple planner and needs nothing more. For the CP-SAT solver ([ADR-0053](../adr/README.md#adr-0053)):

```sh
sudo crates/engined/install-ortools.sh          # curl and unzip; about 70 MB under /usr/lib/homenode
cargo test -p engined --features cpsat
```

## HN_DEV_UNJAILED (dev only)

`pnpm dev` sets `HN_DEV_UNJAILED=1` for agentd so you can iterate without a working sandbox on your machine. It
prints a loud banner, is refused when `CI=true`, and will be inert in release builds (P2) (C-07,
[07-sandbox-and-egress](../architecture/07-sandbox-and-egress.md)). Never set it in CI, scripts, tests or
committed config. agentd also refuses to start while a variable looks like a secret or leads to a keychain or an SSH
agent (C-01); it names the variable, so start `pnpm dev` with `env -u SSH_AUTH_SOCK -u DBUS_SESSION_BUS_ADDRESS` if needed. Anything that tests the sandbox (C-01, C-06–C-09) must run jailed.

## Coding agents

- Read [AGENTS.md](../../AGENTS.md) first; Claude Code also loads [CLAUDE.md](../../CLAUDE.md).
- Personal Claude Code settings go in `.claude/settings.local.json` (gitignored), never in `.claude/settings.json`.
- Hooks and lefthook give fast feedback; CI (`ci-ok`) is the authority. Never `--no-verify`.

## Troubleshooting

| Symptom                                                     | Fix                                                                       |
| ----------------------------------------------------------- | ------------------------------------------------------------------------- |
| `pnpm install` refuses a version published in the last 24 h | wait, or add it to `minimumReleaseAgeExclude` in a reviewed PR            |
| A dependency needs an install script                        | it is blocked by `onlyBuiltDependencies` (C-25); justify it in a PR       |
| `specs:check` reports drift                                 | run `pnpm specs:gen` and commit the output with its source change         |
| `@hn/host` cannot load `hnsqlite.native`                    | `pnpm --filter @hn/host native`; on Windows run it from Git Bash, not WSL |
| `@hn/repo-guard` tests fail in PowerShell                   | run them from Git Bash: PowerShell finds the `bash` of WSL                |
| A hook blocks an edit                                       | run the command the message names; see [CLAUDE.md](../../CLAUDE.md)       |
| `node` cannot run `tools/repo-guard`                        | Node ≥22.18 needed for type stripping; `mise install` gives 24            |
