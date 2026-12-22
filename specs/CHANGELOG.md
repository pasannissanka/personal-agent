# Changelog

All notable spec changes. Format: Keep a Changelog; versions follow the compatibility rule in docs/architecture/11-contracts.md.

## Unreleased

- Initial scaffold: empty dist/, migrations/, fixtures/.
- Added `data-class` v0: `local_only` | `pseudonymizable` | `shareable` (WS01-P0-01).
- Added `tool-name` v0: the C-14 tool-name grammar, 1..64 characters (WS01-P0-06).
- Added `core-tool-name` v0: the 14 core tools in docs/architecture/04. `CoreToolName` is app-owned: adding a member is a minor change; wire contracts type tool names as `tool-name` so older readers accept new core tools (WS01-P0-06).
- Added the personal data model v0 (WS01-P0-03): `trait-*` (7 traits, ADR-0008), `entity-*` (11 core entities) and `log-event`. Every property carries `x-hn-data-class` (C-04).
- Added the kernel IPC v0 (WS01-P0-04), one schema per direction: `ipc-host-request` (run.start, run.resume, run.cancel), `ipc-agent-request` (tool.call, run.finish), `ipc-host-event` (run.expired), `ipc-agent-event` (run.usage), plus `ipc-response` (ack, ok, interrupted, denied) and `ipc-error`. Every message carries a `run-handle` (C-10); resume binds to the host's approval id and call hash (C-13). Added `risk-class` and `capability-manifest` (docs/architecture/08). A rule JSON Schema cannot express is named under `x-hn-refine` (`c14-mcp-tool-name-length`); other validators must implement it.
- Added `registry-object` v0 (WS01-P1-02): one envelope for the 14 registry kinds of ADR-0007 (kind, id, optional pack, semver version, lifecycle state, author, content_hash, body). Kind bodies are opaque stubs until P4.
