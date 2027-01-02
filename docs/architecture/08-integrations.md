Status: target design (v1) · Implemented: the host's MCP client over stdio and HTTP (`apps/host/src/mcp/client`); it checks files and tools against what was approved; install, OAuth and the quarantined reader from P5

# 08 — Integrations

Users add integrations the way Claude's custom connectors work: paste a remote MCP URL (OAuth handled by the host) or register a local MCP command. Each becomes an `mcp_server` registry object, shown to users as a **connector**, with a capability manifest the user approves at install. Only the host talks to it ([C-02](../../CONSTRAINTS.md#c-02)). Its tools appear to agents as `mcp__<server>__<tool>`.

## Connectors (`mcp_server`)

| `kind`      | Transport                              | Pinning                                                                          | Status |
| ----------- | -------------------------------------- | -------------------------------------------------------------------------------- | ------ |
| `mcp-http`  | Remote, OAuth 2.1                      | Tool definitions hash-pinned                                                     | v1     |
| `mcp-stdio` | Local executable, launched via hn-jail | Executable integrity-pinned (unpinned is refused) + tool definitions hash-pinned | v1     |
| `wasm`      | Sandboxed tools                        | —                                                                                | v2     |

- **The host is the only MCP client.** It holds the tokens, launches local servers in sandboxes, and re-exports approved tools to agentd through its `node` MCP server. agentd never sees a token.
- **Tokens are bound to their server** (RFC 8707 resource indicators) and attached only by the egress gateway ([07](07-sandbox-and-egress.md)).
- **Pinning and drift:** tool definitions are hash-pinned at install. A changed definition **suspends** the server until the user approves a diff ([C-16](../../CONSTRAINTS.md#c-16)).
  - `tools.pinned` is one hash of the names, descriptions and arguments of the approved tools, in any order. Other tools of the server are never offered, so they may come, change and go.
  - hostd reads the whole list in each new session before the first call, again when the server says that it changed, and again before a call when the last reading is over an hour old. A difference stops the connector before that call, and its tools are offered to no new run.
  - `integrity` is one hash of every file, directory, link and executable bit (not on Windows) in the server's directory, and of each file outside it that a link leads to or that is a word of the command (`--import=/some/file` is not looked into). hostd compares it before each start. An update of such a file, for example of Node.js, needs a new approval. What these files load in turn, like libraries of the system, is not part of it. A link or an argument that leads to a directory outside is refused.
  - A suspended server becomes `deprecated` in the registry. Its object keeps the approved tools, and the event `registry_object.drifted` holds what the server has now, unless that is too large or holds a secret. Only the user puts an `mcp_server` in force, also one that was suspended.
- **Every tool result is tainted:** it goes through the quarantined reader or is fenced as untrusted input, never treated as instructions ([C-29](../../CONSTRAINTS.md#c-29)).
- **Only approved tools:** the manifest names them by the server's own names. Any other tool of the server is never offered.
- **How private its answers are:** `data_out`, one class for the connector, never less private than `data_in` ([ADR-0057](../adr/README.md#adr-0057), [C-04](../../CONSTRAINTS.md#c-04)). The user chooses it. A tool can also list the `fields` of its answers that may be used; hostd withholds an answer in another form.
- **Risk per tool:** the manifest sets a default risk class, and an approved tool can have its own, so the Approvals inbox applies automatically ([04](04-tools-permissions-hooks.md)).
- **Adding and approving** go through the local contract 1.5, in two steps ([ADR-0050](../adr/README.md#adr-0050)). `connector.preview` reads the server's tools and says what would be in force: the address, the tools with their risk, `data_in`, `data_out`, and the cloud models that may get the answers. `connector.apply` takes only the hash of that, and hostd reads the server again first.
  - The server's words stand in `server_words`, marked `written_by: server`. Only names of tools and the address of a sign-in stand elsewhere, in harmless characters. Clients show them as plain text ([C-29](../../CONSTRAINTS.md#c-29)).
  - `connector.list` also shows suspended connectors. `connector.preview` with `approve` shows each tool as new, the same or changed, with what was approved before, and the tools that are gone. When the files of a local server have changed, hostd starts them only after the user has said so (`new_files`), and without the stored secrets.
  - `connector.sign_in` gives the address to open in the browser, and `connector.sign_in_wait` is answered when that sign-in has ended. A sign-in counts only for that id and exactly that address. A client secret and the secrets of a local server can only be written ([C-21](../../CONSTRAINTS.md#c-21)).
- **Not built yet:** hostd connects no registered server and answers each of these requests with `unsupported` (`WS02-P5-01`, sign-in `WS02-P5-02`).
- **Tool search:** MCP tools load on demand rather than all at once.

## Capability manifest

Shown on the install card; a diff is shown on update. Schema: `packages/spec-schema` (capability, mcp_server).

```yaml
id: notion-local
kind: mcp-stdio
command: ["npx", "@notionhq/notion-mcp-server@1.8.2"]
integrity: sha512-... # unpinned = refused
sandbox: os # os | wasm | container
fs: { read: [$SELF], write: [$TMP] } # nothing else can be granted; home folder unreadable
network: { allow: ["api.notion.com:443"] }
secrets: [{ env: NOTION_TOKEN, vault: "notion/oauth" }] # injected at spawn only
data_in: [shareable, pseudonymizable] # local-only data never flows here
data_out: pseudonymizable # how private its answers are; missing = refused
tools:
  pinned: sha256:...
  default_risk: irreversible
  approved: # the server's other tools are never offered
    - { name: search, risk: read, fields: [/results/*/id, /results/*/title] }
    - { name: create_page, risk: reversible }
limits: { mem_mb: 512, pids: 64, cpu_s: 30, call_timeout_s: 60 }
```

## Quarantined reader

Untrusted text (email, notifications, DMs, bank alerts, roster files, MCP results that carry free text) is read only by a **local model with no tools**, grammar-constrained to JSON, emitting typed records (task stub, shift, transaction, booking) with provenance. Tool-using agents see typed records, not raw text. Prompt: `packs/core/system/reader.md`. Routing: [02](02-harness.md).

## Google and Microsoft

Restricted Google scopes never sit on the vendor's OAuth client in v1, so no annual CASA assessment is needed ([ADR-0022](../adr/README.md#adr-0022), [design/privacy.md](../design/privacy.md)).

| Source                             | Mechanism                     | OAuth client                                | Annual CASA                         | Version                                                                           |
| ---------------------------------- | ----------------------------- | ------------------------------------------- | ----------------------------------- | --------------------------------------------------------------------------------- |
| Google Calendar                    | API, sensitive scope          | Vendor's verified client                    | No                                  | v1                                                                                |
| Drive (roster, statements)         | `drive.file` + Google Picker  | Vendor's verified client                    | No                                  | v1                                                                                |
| Gmail (opt-in)                     | API, read-only                | The user's own Personal-mode Google project | No (personal use)                   | v1                                                                                |
| Gmail (for everyone)               | API, read-only                | Vendor's client                             | Yes                                 | v2                                                                                |
| Outlook, Teams, Microsoft calendar | Graph                         | Vendor's verified multi-tenant app          | No; work tenants need admin consent | v2 as a built-in; in v1 a user can register a Microsoft MCP server as a connector |
| Any app's notifications            | Android notification listener | None                                        | No                                  | v1 (P5)                                                                           |

Gmail content is `local_only`: read locally through the quarantined reader, never sent to a cloud model ([C-04](../../CONSTRAINTS.md#c-04)).

## Android notification listener

Device capability in `packages/capabilities` (P5, WS08): capture behind a rules gate (app allowlist, one-time codes dropped, redaction), survivors forwarded end-to-end encrypted to the node, where they become untrusted items for the quarantined reader. Google Play declaration rules are an open question. iOS has no equivalent; work to-dos there come from node connectors only.

## Skills import (v1.1)

v1.1 is skills import only (phase 7, WS12). Skills from Claude, Codex and Cursor normalise into one `skill` registry object.

| Source format                              | Maps to                                                               | Executes?                                          |
| ------------------------------------------ | --------------------------------------------------------------------- | -------------------------------------------------- |
| Claude / Agent Skills `SKILL.md` folder    | Skill: description, body, resources, scripts                          | Scripts only, sandboxed under the skill's manifest |
| Codex `AGENTS.md`                          | Skill: instructions only                                              | Never                                              |
| Cursor rules (`.mdc`)                      | Skill: instructions; activation globs mapped to pack or entity scopes | Never                                              |
| Claude slash commands (`.claude/commands`) | Skill: manual activation (`userInvocable: true`)                      | Never                                              |

**Internal Skill object:** id, description, source format and hash, activation (`always`, `model-chosen`, `manual`), body, resources, scripts, requested tools, trust level, data clearance.

**Import path:**

1. The user selects a skill source. The host hands the files to a jailed `agentd import` worker; the host never parses them in-process ([C-30](../../CONSTRAINTS.md#c-30)).
2. The worker runs the `pack-format` importer and returns a `Skill` as JSON; the host validates it.
3. `!cmd` lines in source formats become declared scripts; scripts are integrity-pinned, and unpinned scripts are refused ([C-16](../../CONSTRAINTS.md#c-16)).
4. The **skill install card** shows the capability manifest, a quarantined-reader summary of the skill text, and scan flags. Skill text cannot alter the card.
5. On approval the skill is registered; instruction-only skills need an approval card showing the diff.

**Progressive disclosure:** agents see only the skill index (name and description) in L2; the `skill` tool loads the body when chosen and resources on demand; scripts run last and only through the host via `run_skill_script`.

**Narrow, never widen:** a skill's `allowed-tools` can only narrow what the user granted; it cannot add tools ([C-11](../../CONSTRAINTS.md#c-11)).

**Scripts:** run in sibling sandboxes launched by the host (never nested inside agentd), with no network and no sockets in v1.1, counted as risk class read ([C-08](../../CONSTRAINTS.md#c-08)).

Exit criteria for v1.1 are in [plan/roadmap.md](../plan/roadmap.md).

Pack import from Claude Code plugins and Pi packages uses the same `pack-format` codec and jailed import path.

Decisions: [ADR-0006](../adr/README.md#adr-0006), [ADR-0016](../adr/README.md#adr-0016), [ADR-0018](../adr/README.md#adr-0018), [ADR-0022](../adr/README.md#adr-0022), [ADR-0029](../adr/README.md#adr-0029) · Constraints: [C-02](../../CONSTRAINTS.md#c-02), [C-04](../../CONSTRAINTS.md#c-04), [C-08](../../CONSTRAINTS.md#c-08), [C-11](../../CONSTRAINTS.md#c-11), [C-16](../../CONSTRAINTS.md#c-16), [C-29](../../CONSTRAINTS.md#c-29), [C-30](../../CONSTRAINTS.md#c-30)
