# Changelog

All notable spec changes. Format: Keep a Changelog; versions follow the compatibility rule in docs/architecture/11-contracts.md.

## Unreleased

- Initial scaffold: empty dist/, migrations/, fixtures/.
- Added `data-class` v0: `local_only` | `pseudonymizable` | `shareable` (WS01-P0-01).
- Added `tool-name` v0: the C-14 tool-name grammar, 1..64 characters (WS01-P0-06).
- Added `core-tool-name` v0: the 14 core tools in docs/architecture/04. `CoreToolName` is app-owned: adding a member is a minor change; wire contracts type tool names as `tool-name` so older readers accept new core tools (WS01-P0-06).
