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
- **BREAKING** `ipc-host-request` v1 (WS01-P1-01): `run.resume` now requires `run_id`, `agent`, `tier`, `tools` and `state` (optional `parent_run_id`), so a freshly started agentd can resume a run. `run.start` is unchanged. No upcaster: v0 was never released, frames are never stored, and a v0 resume has no state to invent. v0 fixtures are kept. `call_hash` is now `local_only` here and in `ipc-response`, since short arguments can be guessed from it.
- `ipc-agent-request` v1 (WS01-P1-01, additive): new method `run.pause` (handle, state) and optional `tool.call.approval_id`, which only names an approval; the host recomputes the call hash and accepts it once (C-13). `state` is an opaque local_only string of 1..4194304 characters.
- `ipc-response` v1 (WS01-P1-01): new result status `failed` (code `invalid_args` | `unavailable` | `timeout` | `tool_error`, optional untrusted content, required taint) and new `denied` code `approval_invalid`. Both widen closed enums, so a v0 reader rejects them; v0 was never released.
- Added `ipc-cassette` v1 (WS01-P1-01): contract cassettes of hostd/agentd frames. Rule `c09-cassette-frames` (sender direction, request/response pairing) is named under `x-hn-refine`; other validators must implement it.
- Added `model-routing` v0 (WS01-P1-04, ADR-0025): the host-owned routing file (three tiers, jobs that name tiers only, fallback order, optional `maxBudget` in USD per day). `endpoint` describes a tier and is never an address to call. Cloud tiers cannot be cleared for `local_only` in the schema itself. The Rust types accept `false` for the two `fallbackRules` flags, which must be `true`. Two rules are named under `x-hn-refine` (`c04-routing-clearance`, `c27-active-routing-complete`); other validators must implement them.
- Model calls on the child's socket (WS01-P1-05, ADR-0042), additive, so no new version: every frame valid before is still valid, and only a peer that uses the new messages receives them. No upcaster.
  - `ipc-agent-request` v1: new method `model.call` (handle, call_id, job with the `model-routing` job grammar, tier `local` | `small` | `large`, body: the chat completion request as local_only JSON text of 1..4194304 characters).
  - `ipc-agent-event` v0: new method `model.cancel` (handle, call_id). The call is still answered.
  - `ipc-host-event` v0: new method `model.chunk` (handle, call_id, data: local_only untrusted model output of 1..16384 characters), sent only for a 2xx answer.
  - `ipc-response` v1: new result status `answered` (http_status 200..599), which ends a model call. Only a 2xx says that the pieces before it are the whole answer.
  - `ipc-cassette` v1: `c09-cassette-frames` also covers model calls: `answered` or a host `denied` answers `model.call`, `answered` answers nothing else, open model calls do not share a call_id, and a `model.chunk` names one of them.
- Added `tool-args-memory` and `tool-args-run-subagent` v0 (WS06-P1-01): the arguments of the `memory` and `run_subagent` core tools, which hostd validates and the model sees as the input schema. Each is one flat object; which fields a `memory` action needs is checked by the host, which answers `invalid_args`.
