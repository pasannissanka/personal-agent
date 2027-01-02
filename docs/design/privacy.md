Status: target design (v1) · Implemented: — (stub)

# Privacy

The node holds raw data and tokens; the vendor holds neither. Two labels drive every safety decision: each action has a **risk class** ([04](../architecture/04-tools-permissions-hooks.md)) and each piece of data has a **data class**, defined here. Approval and egress rules attach to the class, not the pack, so a new pack inherits them. Product intent: [product.md](product.md). Mechanisms: [07](../architecture/07-sandbox-and-egress.md).

## Data classes

| Class             | Examples                                                                                                 | May leave the node?                                                                         |
| ----------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `local_only`      | Gmail and full-Drive content, DMs, bank alerts and transactions, passport and booking references, tokens | Never, not even pseudonymized                                                               |
| `pseudonymizable` | Shifts, plan blocks, goals, set logs, task stubs, trip skeleton                                          | To LLM providers (and, in v2, the standby capsule) with names, places and employer replaced |
| `shareable`       | Post drafts, public content, generic preferences                                                         | Yes                                                                                         |

Rules ([C-04](../../CONSTRAINTS.md#c-04), [ADR-0018](../adr/README.md#adr-0018)):

- Every spec field and every row declares a data class; there is no default. Rows get theirs at ingestion.
- The host records the highest class each run has read (its taint high-water mark) and blocks egress above the destination's clearance: the model tier's maximum class in the routing config, or a connector's declared `data_in`.
- Context assembly filters each layer by the run's clearance before the model sees it; the `/llm` proxy checks again as a backstop. `search` never offers `local_only` chunks to a run that calls cloud models.
- What a connector answers has the class that its manifest states (`data_out`, [ADR-0057](../adr/README.md#adr-0057)). The user chooses it when they add the connector.
- A child run's clearance is never higher than its parent's.

## What leaves the node, and when

| Destination                         | What                                                                 | When                                                                                                |
| ----------------------------------- | -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Cloud LLM provider                  | `pseudonymizable` and `shareable` context only, pseudonymized        | Only for a run whose taint is at or below the model tier's clearance; local models take the rest    |
| Local model (llama-server)          | Anything the run may read, including `local_only`                    | On the node; no network                                                                             |
| Remote MCP server (user-registered) | Tool arguments within the connector's declared `data_in`             | Through the egress gateway, which attaches the token; denied above clearance                        |
| Google and Microsoft APIs           | Calls the user's packs make, with the user's grants                  | Through the egress gateway                                                                          |
| Relay and paired devices            | Ciphertext only: signed 48-hour bundles, commands, content-free push | Noise IK end-to-end; the relay never sees plaintext or keys ([ADR-0011](../adr/README.md#adr-0011)) |
| Backup                              | Encrypted archive to the user's own storage                          | Nightly; recoverable with a 12-word code the vendor never sees                                      |
| Vendor update endpoint              | Signed release metadata requests; no user content                    | Update checks ([ADR-0024](../adr/README.md#adr-0024))                                               |

All outbound traffic passes the egress gateway, the single choke point ([C-03](../../CONSTRAINTS.md#c-03)); every request is logged locally, and `tools/egress-audit` plants canaries and asserts none leaves. Tokens live in a vault encrypted with a key from the OS keychain (on a headless node, from an operator credential or a key file) and never sync to phones or the cloud. Children of the host never hold tokens or network access of their own.

Untrusted text (email, DMs, web, notifications, MCP results) reaches the model only through the tool-less local quarantined reader or as fenced data ([C-29](../../CONSTRAINTS.md#c-29)), so injected instructions cannot widen what a tool-using agent may do.

## Google and CASA posture

Google requires the annual CASA assessment when an app can reach restricted-scope data "from or through a third-party server", and lists no on-device exception. Restricted scopes therefore never sit on the vendor's OAuth client in v1 ([ADR-0022](../adr/README.md#adr-0022)).

| Source                             | Mechanism                     | OAuth client                                | Annual CASA                         |
| ---------------------------------- | ----------------------------- | ------------------------------------------- | ----------------------------------- |
| Google Calendar                    | API, sensitive scope          | Vendor's verified client                    | No                                  |
| Drive (roster, statements)         | `drive.file` + Google Picker  | Vendor's verified client                    | No                                  |
| Gmail (opt-in)                     | API, read-only                | The user's own Personal-mode Google project | No (personal use)                   |
| Gmail for everyone                 | API, read-only                | Vendor's client                             | Yes (v2)                            |
| Outlook, Teams, Microsoft calendar | Graph                         | Vendor's verified multi-tenant app          | No; work tenants need admin consent |
| Any app's notifications            | Android notification listener | None                                        | No                                  |

Gmail and full-Drive content is `local_only`: it is read on the node by the quarantined reader and never sent to a cloud model. Source and integration detail: [08](../architecture/08-integrations.md).

## No telemetry

- The vendor collects no product telemetry. agentd turns off the Agents SDK's default trace export at startup; traces stay in the host store. Host code, runtime packages and `@hn/log` import no telemetry or trace exporter ([C-20](../../CONSTRAINTS.md#c-20)).
- Logs are structured JSON with IDs, error codes, data class and durations, never user content ([C-26](../../CONSTRAINTS.md#c-26)). Secrets are branded `Redacted` values that cannot be serialized into logs, prompts, specs or the repo ([C-21](../../CONSTRAINTS.md#c-21)).
- Crash reporting is not part of the node until P6, and needs its own ADR and a scrubber that removes all text, reviewed by sandbox-reviewer ([C-20](../../CONSTRAINTS.md#c-20)). A crash report carries stack and error codes, never prompt, tool-result or user text.

## Repo and test data

The repo is public and permanent. Prompts, fixtures, cassettes and eval data use only synthetic personas and the `.test` and `example.com` domains ([C-28](../../CONSTRAINTS.md#c-28)).

## Legal context

Sri Lanka's PDPA Parts I and III take effect on 1 Jan 2027, and GDPR applies to EU users. The v2 standby capsule counts as personal data.
