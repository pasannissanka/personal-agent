# templates

Scaffolds for `/new-package` ([docs/guides/add-a-package.md](../docs/guides/add-a-package.md)). Copy `package/` (TypeScript)
or `crate/` (Rust), drop the `.tmpl` suffix and replace every `{{placeholder}}`; `repo-guard agents-sync` fails on any left over.

| Placeholder                                                                   | Example                               | Meaning                                                                |
| ----------------------------------------------------------------------------- | ------------------------------------- | ---------------------------------------------------------------------- |
| `{{name}}`                                                                    | `validate`, `tool-codegen`, `hn-jail` | npm name after `@hn/` (TS) or crate name (Rust)                        |
| `{{dir}}`                                                                     | `packages/validate`                   | repo-relative package dir                                              |
| `{{zone}}`                                                                    | `shared`                              | `trusted-host`, `runtime`, `client`, `shared`, `edge`, `dev` or `data` |
| `{{ws}}`                                                                      | `WS01`                                | owning workstream                                                      |
| `{{preset}}`                                                                  | `lib`                                 | `@hn/config` tsconfig preset: `lib`, `bun`, `node`, `client`, `worker` |
| `{{phase}}`                                                                   | `P1`                                  | phase the package becomes active                                       |
| `{{purpose}}`                                                                 | `Shared validators over spec-schema`  | one line, no trailing period                                           |
| `{{owns}}`, `{{not_owns}}`, `{{may_import}}`, `{{invariant}}`, `{{arch_doc}}` |                                       | AGENTS.md content; cite C-IDs                                          |

`node`/`bun` presets also add `"@types/node"` / `"@types/bun": "catalog:"` to `devDependencies`. `CLAUDE.md` stays exactly `@AGENTS.md`.
