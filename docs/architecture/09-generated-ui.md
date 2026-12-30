Status: target design (v1) · Implemented: tokens, the first 10 catalog entries as data, the `surface` schema with its check, the linter and resolver of `spec-runtime`, the renderer, and the web export in the desktop window with four empty places and a bridge to hostd; no surface is shown there yet

# 09 — Generated UI

Agents never write UI code. They write a **surface spec** (`surface/1`): signed JSON that names catalog components, binds them to registered queries over the shared data model, and wires actions to registered commands. One TypeScript renderer draws it natively on Android, iOS, web and the Tauri desktop. No AI runs at render time.

## `surface/1`

| Aspect      | Rule                                                                                                                                                                                                 |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shape       | Flat component list with a `root` and string IDs; bindings are JSON Pointers into query results. Mirrors Google's A2UI so an import/export bridge stays mechanical (v2; A2UI is not the wire format) |
| Data        | Named `query` registry objects only (where, order, limit, aggregates such as count and sum). No raw data in the spec                                                                                 |
| Actions     | Registered command IDs only; the command registry sets each action's risk class                                                                                                                      |
| Expressions | A fixed set of formatters, and comparators once a component needs them; no code ([C-15](../../CONSTRAINTS.md#c-15))                                                                                  |
| Styling     | Intents only (tone, emphasis, variant, gap, density presets); no colours, no pixel values                                                                                                            |
| Lint        | `spec-runtime` lint rejects violations and returns repair hints to the authoring agent                                                                                                               |
| Signing     | Surfaces are signed; clients verify before rendering. One built into hostd is covered by the node bundle ([C-22](../../CONSTRAINTS.md#c-22))                                                         |

The body of a `surface` object is the spec `surface`: `catalog`, `title`, `root`, `components` and `queries`.

- **Queries:** `queries` gives each registered query that the surface uses a name, and literal arguments if it takes any (none does yet). What a query says and gives: [05](05-registry.md#the-body-of-a-query). A pointer starts with that name: `/tasks/rows` leads into the result of the query called `tasks`. Inside the `item` of a List it leads into the row instead.
- **Formats:** `date`, `time`, `duration` (from minutes), `number` and `money` (the currency is the field `currency` beside the amount).
- **Command arguments:** text, numbers, true or false, or pointers. They are what the surface asks for; hostd checks them like any other request, and the risk class comes from the command registry ([C-13](../../CONSTRAINTS.md#c-13)).
- **`validateSurface`** in `@hn/validate` checks what the schema cannot say: one tree from the root with every component used exactly once, at most 16 levels, at most 32 queries, at most 16 arguments for each query and command, at most 2,000 components drawn when every list is full (a list without `max_rows` counts as 50 rows), and no pointer to a query that the surface does not name. Each finding about a component names it.
- **`lintSurface`** in `@hn/spec-runtime` runs that check, and against the registry it finds an unknown query, command or format, and a pointer to a field that the query does not have. Each finding has a hint how to repair it, with the names that would be right.
- **`resolveSurface`** turns a surface and the results of its queries into a tree of components with plain values, text and states. A surface with a finding is not resolved. It draws at most 50 rows of a list and 2,000 components, cuts a text at 2,000 characters, and gives the strictest data class of the results. A Button whose arguments are not all there is `disabled`.
- **Reading a surface:** a local client sends `surface.read` with the id of a surface. hostd answers with its body and the result of each of its queries, with the data class of the result and the time it was read. A client cannot send a surface or a query, and reading starts no agent and no model.
- **Fallbacks:** a component that the client does not know becomes the `fallback` of its catalog entry with the same content, as often as needed. An Agenda becomes a List with an item of time and title for each row. A Button becomes its words, which cannot be pressed.

## Catalog `homenode.core@1`

About 40 components. Component metadata (IDs, prop schemas, `lowersTo`, fallback, `widgetSlot`) lives in `packages/spec-schema` so the host's linter and compile-down need no React; `packages/ui-catalog` implements the components against it. In v0 these are `surface-component` (props), `ui-catalog-entry` (group, states, `fallback`, `widget`) and `UI_CATALOG` for Stack, Section, Card, List, Text, Badge, Stat, Progress, Agenda and Button; `lowersTo` comes with compile-down in P3.

| Group   | Components                                                                                                                   | Binds to                                                                       | Limits                                                               |
| ------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| Layout  | Stack, Row, Grid, Section, Card, Tabs, List                                                                                  | Entity lists                                                                   | Grid 1–4 columns; Tabs 5 max                                         |
| Input   | TextField, NumberField, Select, MultiSelect, Toggle, DateField, TimeField, DateRange, DurationField, Slider, Stepper, Rating | Text, number, quantity, money, enum, ref, bool, date, time, interval, duration | —                                                                    |
| Display | Text, Badge, Stat, Progress, Timeline, Agenda, Table                                                                         | Any field via formatters; events, plan blocks, shifts                          | Table 50 rows max                                                    |
| Chart   | Line, Bar, Ring, Sparkline, Heatmap                                                                                          | Time-series metrics, ratios                                                    | Bar 4 series max; Heatmap falls back to Table; text summary required |
| Action  | Button, Approval (native), QuickLog                                                                                          | Commands, proposals, metrics, tasks                                            | QuickLog 3 fields max                                                |
| Media   | Image, MapPin                                                                                                                | Media blobs, places                                                            | Image alt text required                                              |

## Widgets

Five templates with typed slots, not free trees: `w.stat`, `w.progress`, `w.agenda3`, `w.list5`, `w.action` (`packages/widgets`). A spec opts in by filling slots; the linter suggests a template (Stat → `w.stat`). One-tap widget actions are allowed only for **reversible** commands. Widget snapshots are fully resolved by the node.

## Offline and data resolution

- The node resolves each surface's queries into the signed **48-hour bundle**: windowed slices (500 rows max, only referenced fields), node-computed aggregates with an "as of" time, fully resolved widget snapshots ([10](10-transport-and-sync.md)).
- The client re-runs filters and sorting over slices plus its outbox, so offline edits show immediately.
- A surface is **offline-safe** only when every binding is in its slice or pre-resolved; otherwise affected parts grey out with "as of HH:MM".

## Versioning

The catalog only grows (semver). Clients report their catalog version on every sync; the node **compiles specs down** to it, and unknown components use their declared fallback instead of blanking the screen. Bundles are signed per device and support the current and previous major catalog versions.

## Navigation

A fixed shell of at most five tabs: Today, Approvals, Packs hub, plus up to two user-pinned packs. Every pack surface lives on one dynamic route, `/p/[pack]/[surface]`.

Shared surfaces fed by every pack: **Today** (one ordered list across packs), **Approvals** (every irreversible or external action, with reason and undo where possible), **Ask / explain** ("why is gym at 4pm?" answered from plan-block reason codes), **Sources** (connected accounts, health, what each pack may read).

## Clients

One Expo (React Native) app builds Android, iOS and web; its web export runs inside the Tauri 2 desktop shell. Tauri does only tray, autostart, starting and supervising the node service, and a local-socket bridge; Tauri mobile targets are not used.

| Client          | Built from                     | Reaches the node via                     | Extras                                                                 |
| --------------- | ------------------------------ | ---------------------------------------- | ---------------------------------------------------------------------- |
| Android (first) | Expo app                       | Relay (end-to-end encrypted); LAN opt-in | Notification listener, widgets, alarms, Live Updates                   |
| iOS             | Expo app                       | Relay                                    | Widgets, AlarmKit, Live Activities; no notification access             |
| Web             | Expo web export                | Relay only                               | Read and approve; paired by a phone; 12-hour sessions                  |
| Desktop         | Expo web export inside Tauri 2 | Local socket                             | Tray, autostart, node supervision, pairing QR, connector install cards |

| Package             | Zone   | Role                                                                        |
| ------------------- | ------ | --------------------------------------------------------------------------- |
| `@hn/spec-runtime`  | shared | Lint, compile-down, resolver, functions, offline overlays (host and client) |
| `@hn/spec-renderer` | client | Component registry and fallbacks                                            |
| `@hn/ui-catalog`    | client | `homenode.core@1` components (native, web)                                  |
| `@hn/tokens`        | client | Design tokens → RN theme, CSS variables, widget assets                      |
| `@hn/widgets`       | client | The five widget templates                                                   |
| `@hn/client-store`  | client | Bundle cache, outbox, navigation state (SQLite)                             |
| `@hn/capabilities`  | client | Expo modules: notification listener, camera (health and location are v2)    |
| `@hn/protocol`      | shared | Noise session, bundle verification, command outbox wire types               |

`apps/client` is an Expo app with only its web export so far; the phones follow in step C. The export is one script file. The desktop window runs that and nothing else: no inline script, no `eval`, and no address outside. It allows one inline style, the empty element that react-native-web fills by script, by its hash ([C-15](../../CONSTRAINTS.md#c-15)). The page reaches hostd through one command of the app and one channel for events. The app lets only listed requests pass and checks both directions against the contract. The stubs of the other client packages are plain TypeScript ([12](12-repo-and-boundaries.md)).

## Device capabilities

Location, sensors, camera, health and notifications are registered **capabilities** a pack requests. The user sees an in-app consent card first, then the OS permission prompt.

## Store stance

Specs are signed data rendered by components compiled into the app: no downloaded code, no `eval`, no WebView for pack UI ([C-15](../../CONSTRAINTS.md#c-15)). This keeps the app within App Store rule 2.5.2.

Decisions: [ADR-0010](../adr/README.md#adr-0010), [ADR-0015](../adr/README.md#adr-0015), [ADR-0012](../adr/README.md#adr-0012) · Constraints: [C-15](../../CONSTRAINTS.md#c-15), [C-22](../../CONSTRAINTS.md#c-22), [C-24](../../CONSTRAINTS.md#c-24)
