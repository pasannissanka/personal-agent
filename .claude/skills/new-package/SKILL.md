---

name: new-package
description: Scaffold a new workspace package or Rust crate from templates/, register its trust zone and allowed imports, and prove it with pnpm verify. Manual only.
argument-hint: <dir, e.g. packages/foo or crates/hn-foo> <zone> <one-line purpose>
allowed-tools: Read, Grep, Glob, Write, Edit, Bash(cp _), Bash(mkdir *), Bash(pnpm install), Bash(pnpm verify*), Bash(pnpm guard_), Bash(pnpm boundaries), Bash(pnpm --filter _), Bash(cargo check_), Bash(git status*), Bash(git diff*)
disable-model-invocation: true
---

# new-package

Follow `docs/guides/add-a-package.md`. Rules: C-24 (zones and public entries), C-05 (host dependencies),
C-25 (supply chain). Decision: ADR-0023. A new package that adds a trust zone or crosses one needs an ADR first.

## Steps

1. Parse `$ARGUMENTS`: dir, zone (`trusted-host|runtime|client|shared|edge|dev|data`), purpose. Stop if the dir
   exists, the zone is unknown, or the purpose duplicates a package in `docs/architecture/12-repo-and-boundaries.md`.
2. Copy `templates/package/` (TS) or `templates/crate/` (Rust) to the dir and fill every placeholder: name
   `@hn/<dir-name>`, zone, owning workstream, active phase, purpose. Keep `AGENTS.md` ≤40 lines; `CLAUDE.md` is
   exactly `@AGENTS.md`.
3. Crates: add the dir to `[workspace] members` in root `Cargo.toml`.
4. List the allowed `@hn` deps for the new dir. Editing `.dependency-cruiser.cjs` (zone regex and
   `ALLOWED_HN_DEPS`) and the package table is a sensitive change: show the human the exact edit and let the
   approval prompt decide.
5. Add the dir name to the commit scope list in `docs/dev/conventions.md`.
6. `pnpm install`, then `pnpm verify` (or `cargo check` + `pnpm guard` for a crate). The stub test must pass.
7. Report the files created, the zone rule added and the verify result. Commit scope `repo`.
