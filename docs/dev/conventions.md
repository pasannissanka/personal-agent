# Code conventions

One way to do each thing, so the codebase reads the same everywhere. Mechanical rules live in `biome.json`,
`packages/config/tsconfig/*.json` and `.dependency-cruiser.cjs`; this page explains them and covers what tools
cannot check. Tests: [testing](testing.md). Repo layout: [12-repo-and-boundaries](../architecture/12-repo-and-boundaries.md).

## TypeScript

- ESM only (`"type": "module"`). Packages export TS source (`"exports": { ".": "./src/index.ts" }`); no build step
  and no project references until a package needs one ([ADR-0023](../adr/README.md#adr-0023)).
- `@hn/config` presets: `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax`,
  `isolatedModules`, `moduleResolution: bundler`. Each package extends its zone preset (`lib`, `bun`, `node`,
  `client`, `worker`).
- Biome is lint and format. Errors include `noExplicitAny`, `noNonNullAssertion`, `useImportType`, `noFocusedTests`,
  `noSkippedTests`, `noGlobalEval`, and per-zone `noRestrictedGlobals` / `noConsole` (CONSTRAINTS.md lists which).
- Prefer discriminated unions and branded types over flags and bare strings for IDs (`RunScopeHandle`, `EntityId`).
  `unknown` at the edge, never `any`. No `as` on external data.
- Types are documentation: a public function has explicit parameter and return types.

## Zod at boundaries only

- Parse at every boundary: IPC and sockets, HTTP, files, env, CLI args, MCP results, model output.
- Inside a package, trust the types. Do not re-validate.
- Types come from `@hn/spec-schema` via `z.infer`; never redeclare a contract type by hand. JSON Schema in
  `specs/dist` is the validator of record ([ADR-0009](../adr/README.md#adr-0009)).
- Model output goes through the generated validator; never `JSON.parse` plus a cast, never regex-scrape.
- The validator returns `Issue[]`; it does not throw.

## Errors

- Throw `HnError` subclasses with a stable `code` from a closed union, written `area.reason`
  (`registry.invalid_ref`, `egress.denied`). Tests assert on `code`, never on message text.
- No empty `catch`. Catch only to add context, convert to an `HnError`, or fail closed.
- The host fails closed: an error in a permission, hook, approval, egress or launch path denies the call (C-07, C-12).
- Error messages never contain user content or secrets (C-21, C-26).

## Logging

- Use `@hn/log` only (zero deps; structured JSON). `console.*` is a Biome error in host, runtime and shared code (C-26).
- Log IDs, codes, data class, counts and durations. **Never user content** (messages, entity fields, prompts, model
  output) and never secrets (C-21, C-26).
- Wrap sensitive values in `Redacted<T>`; the logger refuses to serialise it. Pass tokens around as `Redacted<string>`.
- No trace or telemetry export (C-20).

## Naming

| Thing                                   | Style            | Example                |
| --------------------------------------- | ---------------- | ---------------------- |
| Files and dirs                          | kebab-case       | `run-scope.ts`         |
| Types, classes                          | PascalCase       | `AgentDefinition`      |
| Values, functions                       | camelCase        | `mintRunScope`         |
| Registry kinds, spec fields on the wire | snake_case       | `entity_type`          |
| Error codes                             | `area.reason`    | `registry.invalid_ref` |
| Packages                                | `@hn/<dir-name>` | `@hn/spec-runtime`     |

**Tool-name grammar (C-14):** core tools `snake_case`; MCP tools `mcp__<server>__<tool>`; pack tools
`pack__<pack>__<name>`; every name matches `^[a-zA-Z0-9_-]{1,64}$`; IDs inside a name never contain `__`. The regex
is one exported constant in `@hn/validate`; tests import it, never copy it.

Use current names only ([glossary](../glossary.md)); `repo-guard names` fails on retired names.

## Layout

- `src/index.ts` is a package's only public entry. Never deep-import another package's internals (C-24).
- No app imports another app; packages never import apps (C-24).
- Tests sit next to the code ([testing](testing.md#file-naming)).
- Host modules live under `apps/host/src/<module>/index.ts`; Bun-only APIs stay behind `src/platform/`.
- Prompts live only in `packs/core` (C-27).

## Commits and branches

- **Conventional Commits:** `type(scope)!: subject`, types `feat|fix|docs|chore|refactor|test|perf|build|ci|revert`.
  lefthook checks the shape.
- **Scopes:** the package's dir name (`packs/core` uses `pack-core`), or one of `repo|docs|adr|ci|deps|plan`.
  Current dir scopes: `host`, `agentd`, `client`, `desktop`, `relay`, `pack-core`, `spec-schema`, `validate`, `protocol`, `spec-runtime`,
  `log`, `harness-core`, `llm`, `pack-format`, `spec-renderer`, `ui-catalog`, `tokens`, `widgets`, `client-store`,
  `capabilities`, `testkit`, `config`, `repo-guard`, `codegen`, `spec-lint`, `schema-compat`, `egress-audit`,
  `gh-bootstrap`, `specs`, `evals`, `e2e`, `hn-jail`, `engined`, `hn-specs`. Adding a package adds its scope here.
- **Footer:** `Refs: WSnn-Pn-kk`. **DCO:** `Signed-off-by:` (lefthook adds it; [ADR-0030](../adr/README.md#adr-0030)).
- **Branches:** trunk-based. `wsNN/pN-kk-slug` per task card; `spike/<name>` for spikes (never merged). Agents
  never push to `main`; PRs are squash-merged after `ci-ok`.
- Breaking change: `!` after the scope and a `BREAKING CHANGE:` footer.
