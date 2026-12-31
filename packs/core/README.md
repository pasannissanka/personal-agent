# @hn/pack-core

The built-in `core` pack: the only place prompts live (C-27). Data, not code; compiled to registry
JSON by the host build (ADR-0016). Same on-disk layout as a Claude Code plugin.

| Path                       | What                                                        | Becomes                                 |
| -------------------------- | ----------------------------------------------------------- | --------------------------------------- |
| `pack.json`                | Manifest (superset of plugin.json)                          | `pack` registry object                  |
| `HOME.md`                  | L1 template, fictional values, per-section data class       | seed for the user's global `memory` row |
| `agents/coordinator.md`    | The main agent (`role: coordinator`)                        | `agent` (AgentDefinition)               |
| `agents/pack-architect.md` | Pack drafting agent                                         | `agent` (AgentDefinition)               |
| `system/*.md`              | L0 harness, quarantined reader, compaction, session summary | system prompts (not AgentDefinitions)   |
| `queries/*.json`           | What a surface reads: records of one type, with conditions  | `query`                                 |
| `surfaces/*.json`          | What the app shows without a model: Today                   | `surface`                               |
| `CHANGELOG.md`             | Per-prompt history with eval scores                         |                                         |

Authoring conventions:

- `<!-- ... -->` comments are authoring guidance; the compiler strips them before the prompt reaches a
  model (open question: confirm in the AgentDefinition compiler, WS04/WS05).
- `status: draft` and `role` are authoring fields; all prompts are drafts until their P4/P5 evals pass.
- `promptHash` is computed at build time and never stored in a file.
- No `.mcp.json`, hooks or pack tools here: core ships no MCP servers, and packs never change model
  routing (that is `apps/host/config/model-routing.default.json`, ADR-0025).

Change a prompt: `docs/guides/change-a-prompt.md` or the `prompt-change` skill. Evals: `evals/`.
