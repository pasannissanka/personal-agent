# Changelog

All notable spec changes. Format: Keep a Changelog; versions follow the compatibility rule in docs/architecture/11-contracts.md.

## Unreleased

- Initial scaffold: empty dist/, migrations/, fixtures/.
- Added `data-class` v0: `local_only` | `pseudonymizable` | `shareable` (WS01-P0-01).
- Added `tool-name` v0: the C-14 tool-name grammar, 1..64 characters (WS01-P0-06).
- Added `core-tool-name` v0: the 14 core tools in docs/architecture/04. `CoreToolName` is app-owned: adding a member is a minor change; wire contracts type tool names as `tool-name` so older readers accept new core tools (WS01-P0-06).
- Added the personal data model v0 (WS01-P0-03): `trait-*` (7 traits, ADR-0008), `entity-*` (11 core entities) and `log-event`. Every property carries `x-hn-data-class` (C-04).
- Added the kernel IPC v0 (WS01-P0-04): `ipc-request` (run.start, run.resume, run.cancel, tool.call, run.finish), `ipc-response` (ack, ok, interrupted, denied), `ipc-error`, `ipc-event` (run.usage, run.expired), `run-handle` (C-10), `risk-class`, and `capability-manifest` (docs/architecture/08; tool names checked against C-14).
