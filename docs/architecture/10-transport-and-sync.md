Status: target design (v1) · Implemented: — (stub)

# 10 — Transport and sync

The node is the **only planner** (single leader). Phones record facts and intents and replay them when connected. Because the home computer often sleeps (a closed-lid Mac or Windows Modern Standby block scheduled wakes), the node computes ahead and the phone holds a signed plan, instead of relying on the node waking up.

## Transport

| Path         | Mechanism                                                                           | Status |
| ------------ | ----------------------------------------------------------------------------------- | ------ |
| Default      | Noise IK over WebSocket through a **blind relay** (`apps/relay`, Cloudflare Worker) | v1     |
| LAN direct   | Opt-in (Android 17 requires the local-network permission)                           | v1     |
| Desktop      | Local socket via the Tauri bridge ([ADR-0046](../adr/README.md#adr-0046))           | v1     |
| Peer-to-peer | —                                                                                   | v2     |

- **The relay is blind:** it forwards ciphertext, never holds session keys or sees plaintext, and imports only `@hn/protocol` envelope types and `@hn/spec-schema` ([C-23](../../CONSTRAINTS.md#c-23)). It also provides content-free push (FCM, APNs), device identity and the update-rollout endpoint ([13](13-deployment.md)).
- **Pairing:** QR code shown by the node (desktop tray), Noise IK handshake. **Revocation** removes a device on the node and at the relay.
- **Web** is paired by a phone and limited to 12-hour sessions; read and approve only.
- `@hn/protocol` is the one TypeScript implementation for host and all clients (Noise session, bundle signature check, wire types); test vectors live in `specs/fixtures`.

## Who writes what

| Writer             | May write                                                                                   | Conflict rule                                                                                |
| ------------------ | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Node               | Plans, entities, snapshots                                                                  | Single leader                                                                                |
| Phone              | Facts (set logs, sleep, task done, offline approvals); plan overlays ("moved gym to 18:00") | Logs append-only; task status only moves forward; overlays replayed as intents and re-solved |
| Web                | Online commands only (approve, mark done)                                                   | Applied on arrival                                                                           |
| Standby agent (v2) | Proposals                                                                                   | Replayed by the node on wake                                                                 |

## What the phone holds

| Item           | Content                                                                                                                                                                          |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Plan bundle    | Signed, per device, **48 hours**: surface slices (≤500 rows, referenced fields only), node-computed aggregates with `asOf`, resolved widget snapshots ([09](09-generated-ui.md)) |
| Outline        | Days 3 to 7, skeleton only                                                                                                                                                       |
| Capture log    | Offline facts                                                                                                                                                                    |
| Command outbox | Commands with **ULID + HLC**, so replays are idempotent and ordered                                                                                                              |

Bundles are signed by the node and verified on the client before use ([C-22](../../CONSTRAINTS.md#c-22)).

## Sync cycle

```mermaid
sequenceDiagram
  participant P as Phone
  participant R as Relay (blind)
  participant N as Node
  N->>N: evening build: ingest, solve, resolve surfaces
  N->>R: signed 48h bundle (ciphertext)
  R-->>P: content-free push
  P->>R: fetch (Noise IK)
  R-->>P: bundle ciphertext
  Note over P: offline: render from bundle; append facts and overlays to outbox
  P->>R: outbox commands (ULID + HLC), queued in relay mailbox
  Note over N: node asleep
  N->>R: on wake: drain mailbox
  N->>N: replay facts, re-solve overlays as intents
  N->>R: new bundle + diff card
  R-->>P: push, fetch, replace overlay
```

## Node sleep

| Node asleep for | Phone behaviour                                                                                 |
| --------------- | ----------------------------------------------------------------------------------------------- |
| < 36 h          | Normal: renders the bundle with "as of HH:MM"; leave-by alerts and alarms computed on the phone |
| 36 h            | Warns the user                                                                                  |
| 48 h            | Only a skeleton plan remains (v2: the standby tier takes over)                                  |

The morning-brief walk-through is in [design/product.md](../design/product.md#scenario-the-morning-brief-with-the-node-asleep).

Decisions: [ADR-0011](../adr/README.md#adr-0011), [ADR-0012](../adr/README.md#adr-0012) · Constraints: [C-22](../../CONSTRAINTS.md#c-22), [C-23](../../CONSTRAINTS.md#c-23), [C-24](../../CONSTRAINTS.md#c-24)
