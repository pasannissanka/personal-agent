@AGENTS.md

# Claude Code notes

Everything above is shared with other agents. Below is Claude Code only.

## Subagents (`.claude/agents/`)

| Agent               | Required when                                                                                                                                                              |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `boundary-reviewer` | the diff adds or moves a package, imports across zones, or edits `package.json` deps, `.dependency-cruiser.cjs` or `deps.allowlist.json`                                   |
| `sandbox-reviewer`  | the diff touches `.github/sensitive-paths.txt` paths (hn-jail, launcher, egress, vault, IPC specs); verdict goes in the PR's Security review block; `security: true` cards |
| `spec-steward`      | any change under `packages/spec-schema`, `specs/fixtures`, `specs/migrations` (via `/spec-change`)                                                                         |
| `test-author`       | new behaviour or a bug fix needs tests written first; it edits only tests, fixtures and `packages/testkit`                                                                 |
| `prompt-reviewer`   | any change to the prompt surface (via `/prompt-change`)                                                                                                                    |

Reviewers are read-only and report by C-ID. Resolve every BLOCK before `/verify`.

## Skills (`.claude/skills/`)

`/workstream-task [WSnn-Pn-kk]` start a task · `/verify` finish one · `/spec-change` · `/prompt-change` ·
`/new-package <dir>` · `/new-adr <title>` · `/phase-status [Pn]`. Each is a thin wrapper over a guide in `docs/guides/`.

## Hooks (`.claude/settings.json` → `.claude/hooks/*.mjs` → `tools/repo-guard`)

- PreToolUse on edits: generated and guardrail files are **denied**; sensitive paths and Accepted ADRs **ask**.
- PreToolUse on Bash: denies `--no-verify`, disabling lefthook, force push, push to `main`, `curl | sh`, `sudo`,
  publishing, shell writes to generated or sensitive paths, and `pnpm add` to `apps/host` without an allowlist entry.
- PostToolUse: advice only (run `/spec-change`, `/prompt-change`, a reviewer; `.only`/`.skip`; retired names).
- Stop: re-checks changed files and blocks the stop on a violation. SessionStart: branch, task, phase.

When a hook blocks you: read the reason, run the command it names (`pnpm specs:gen`, `adr-index --write`, a regenerate
flag), or stop and ask the human. Never work around a hook (shell redirection, renaming, a different tool); CI runs
the same checks. `.claude/settings.json` and `.claude/hooks/**` are human-edited.

## Personal overrides

Put personal permissions, model choice or env in `.claude/settings.local.json` (gitignored). Never use it to loosen a
`deny`. `HN_DEV_UNJAILED` is a dev-only escape hatch ([dev-setup](docs/guides/dev-setup.md)); never set it in CI or commit it.
