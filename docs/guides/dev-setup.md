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
  hostd keeps its data in `HN_DATA_DIR` (default `~/.homenode`). Without an OS keychain, set `HN_NODE_KEY_PLACE=file` ([ADR-0037](../adr/README.md#adr-0037)).
- `pnpm --filter @hn/<name> test` runs one package's tests; `pnpm verify:fast` covers affected packages.
- `pnpm eval:replay` runs keyless replay evals. Recording (`pnpm eval:record`) needs model keys and is maintainer-only.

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
| A hook blocks an edit                                       | run the command the message names; see [CLAUDE.md](../../CLAUDE.md)       |
| `node` cannot run `tools/repo-guard`                        | Node ≥22.18 needed for type stripping; `mise install` gives 24            |
