# @hn/repo-guard

One implementation of the repo's mechanical guardrails (ADR-0031), called by Claude Code hooks, lefthook and CI.
CI (`pnpm guard`, job `guard`, behind `ci-ok`) is the authority. Zero npm deps; Node >= 22.18 type stripping:
`node tools/repo-guard/src/main.ts <command>` (`--help` for commands and options).

Commands: `names`, `agents-sync`, `constraints`, `generated`, `sensitive-paths`, `codeowners`, `host-deps`,
`fixture-refs`, `adr-index`, `prompt-guard`, `pii-scan`, `all`. `generated` and `prompt-guard` compare a diff: CI passes
`--base <ref>`; without it they look at uncommitted changes. Exit 0 = pass or skipped (missing input; `--strict` fails),
1 = violations, 2 = usage error. See [AGENTS.md](AGENTS.md) to change a check.
