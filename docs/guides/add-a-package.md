# Add a package or crate

Every package looks the same, so a newcomer (human or agent) knows where everything is. Coding agents: the
`/new-package` skill runs these steps. Rules: C-24 (zones, public entries), C-05 (host dependencies), C-25
(supply chain). Package table and zones: [12-repo-and-boundaries](../architecture/12-repo-and-boundaries.md).

## Before you start

- Check the package table: does an existing package already own this? Prefer extending it (rule of three).
- Pick one zone: `trusted-host`, `runtime`, `client`, `shared`, `edge`, `dev`, `data`. A new zone, or a package
  whose imports cross a trust boundary, needs an ADR first ([write-an-adr](write-an-adr.md)).
- Decide the allowed `@hn` imports. Shared packages import no platform or UI framework (C-24).

## Steps

1. **Copy the template.** `templates/package/` for TypeScript, `templates/crate/` for Rust. Fill every placeholder:
   - `package.json`: `"name": "@hn/<dir-name>"`, `private`, `"type": "module"`, `"license": "Apache-2.0"`,
     `"exports": { ".": "./src/index.ts" }`, scripts `typecheck`, `test`, `lint`. Versions come from the pnpm catalog
     (`"catalog:"`); a new third-party dep needs a catalog entry first.
   - `tsconfig.json` extends the zone preset from `@hn/config` (`lib`, `bun`, `node`, `client`, `worker`).
   - `vitest.config.ts` extends `@hn/config`'s preset.
   - `src/index.ts` exports `PACKAGE_NAME`; `src/index.test.ts` asserts it (a real test, not `passWithNoTests`).
   - `README.md` (≤10 lines), `AGENTS.md` from `AGENTS.md.tmpl` (≤40 lines, fixed sections), `CLAUDE.md` = exactly
     `@AGENTS.md`.
2. **Crates:** add the dir to `[workspace] members` in root `Cargo.toml`. Every crate ships a smoke test.
3. **Boundaries.** In `.dependency-cruiser.cjs`, add the dir to its zone regex and to `ALLOWED_HN_DEPS` (this generates
   `C-24-allowed-deps-<dir>`). Add the row to the package table in `12-repo-and-boundaries.md`. Both are sensitive
   paths: the PR needs a Security review block and a `boundary-reviewer` pass.
4. **Host dependencies** (only `apps/host`): every npm dep needs an entry in `apps/host/deps.allowlist.json` with
   `range`, `reason` and `adr` (C-05). The Bash hook blocks `pnpm add` to the host without it.
5. **Commit scope.** Add the dir name to the scope list in [conventions](../dev/conventions.md#commits-and-branches).
6. **Prove it.** `pnpm install`, then `pnpm verify`. `repo-guard agents-sync` checks the README, AGENTS.md line cap
   and CLAUDE.md shim; `pnpm boundaries` checks the new rule.
7. Commit with scope `repo`: `feat(repo): add @hn/<name> package`.

## Removing a package

Delete the dir, its zone entries and allowlist rows, and its scope in the same PR. Tests and types give you the
confidence to delete; dead packages are worse than none.
