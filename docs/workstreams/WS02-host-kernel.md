---
id: WS02
title: "Host kernel"
lead_lens: "Architect"
reviewers: [boundary-reviewer, sandbox-reviewer, test-author]
owns:
  - "apps/host/src/main.ts"
  - "apps/host/src/store/**"
  - "apps/host/src/vault/**"
  - "apps/host/src/registry/**"
  - "apps/host/src/harness/**"
  - "apps/host/src/scheduler/**"
  - "apps/host/src/bundle/**"
  - "apps/host/src/cli/**"
  - "apps/host/src/platform/**"
  - "apps/host/package.json"
  - "packages/log/**"
depends_on: [WS01]
phases: [P0, P1, P2, P3, P4, P5, P6, P7]
tasks:
  - id: WS02-P0-01
    title: "P0-SPK-a1 SQLCipher + sqlite-vec in a compiled Bun binary"
    phase: P0
    depends_on: [WS00-P0-01]
    paths: ["spike/**"]
    acceptance:
      - "On branch spike/w1-host-runtime (never merged): a bun build --compile binary opens SQLCipher, loads sqlite-vec and FTS5, inserts 10k rows and runs a KNN query"
      - "Runs through workflow_dispatch on all six targets; each reports pass or fail, timings and the CI run URL"
      - "The macOS result states whether the system SQLite blocked extension loading (R1)"
    gate: P0-GATE-01
    size: M
    security: false
  - id: WS02-P0-02
    title: "P0-SPK-a2 keychain + P0-SPK-a3 Pi 4 memory"
    phase: P0
    depends_on: [WS00-P0-01]
    paths: ["spike/**"]
    acceptance:
      - "On branch spike/w1-host-runtime (never merged): keychain write, read and delete round trip on macOS, Windows, Linux with libsecret, and the headless Linux/Docker fallback; pass or fail with run URL each"
      - "RSS on a Raspberry Pi 4 (4 GB) measured and compared with the budgets frozen in ADR-0003"
    gate: P0-GATE-01
    size: M
    security: false
  - id: WS02-P1-01
    title: "@hn/log and Redacted<T>"
    phase: P1
    depends_on: [WS00-P0-03]
    paths: ["packages/log/**"]
    acceptance:
      - "Structured JSON logger with zero dependencies"
      - "Redacted<T> never serialises its value: a canary secret is absent from every log line and JSON.stringify output (C-21)"
      - "A canary user-content string passed as a message field is rejected or dropped (C-26)"
    gate: P1-GATE-04
    size: S
    security: true
    labels: ["risk:security"]
  - id: WS02-P1-02
    title: "Store open, platform port and migrations"
    phase: P1
    depends_on: [WS02-P1-01]
    paths: ["apps/host/src/store/**", "apps/host/src/platform/**", "apps/host/package.json"]
    acceptance:
      - "Opens SQLCipher with a key obtained through the platform port; a wrong key fails closed"
      - "sqlite-vec and FTS5 load in the compiled host binary on the Linux CI target"
      - "Expand-only migrations with a version table; migrating from empty is tested"
      - "Only apps/host/src/store opens the database (pnpm boundaries green, C-01, C-24)"
    gate: P1-GATE-01
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS02-P1-03
    title: "Event log, projectors and state hash"
    phase: P1
    depends_on: [WS02-P1-02, WS01-P1-01]
    paths: ["apps/host/src/store/**"]
    acceptance:
      - "Append-only event log; projectors build state tables from events only"
      - "State hash over projected state; a property test with seeded testkit factories replays from empty to the same hash"
    gate: P1-GATE-01
    size: M
    security: false
  - id: WS02-P1-04
    title: "Vault"
    phase: P1
    depends_on: [WS02-P1-02]
    paths: ["apps/host/src/vault/**", "apps/host/src/platform/**"]
    acceptance:
      - "Secrets kept in the OS keychain through the platform port, with the headless fallback chosen by P0-SPK-a2"
      - "Vault values are Redacted<T>; a test proves no IPC response carries a raw secret (C-01, C-21)"
      - "Only hostd imports the vault (pnpm boundaries green)"
    gate: P1-GATE-02
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS02-P1-05
    title: "Registry state machine"
    phase: P1
    depends_on: [WS02-P1-03, WS01-P1-02]
    paths: ["apps/host/src/registry/**"]
    acceptance:
      - "Lifecycle transitions are events; illegal transitions are rejected with a typed error"
      - "Objects pass @hn/validate before activation; hostd never parses untrusted pack files in process (C-30)"
      - "Replaying registry events reproduces the state hash"
      - "A submitted object's state, author and content_hash are claims (WS01-P1-02): it starts at draft, the author comes from the authenticated source, and a content_hash that does not match the recomputed one is refused"
      - "A tool object without a pack and a pack object with one are refused; the composed pack__<pack>__<id> name is validated as a ToolName, never truncated or used bare (C-14)"
    gate: P1-GATE-06
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS02-P1-06
    title: "Permissions"
    phase: P1
    depends_on: [WS02-P1-05]
    paths: ["apps/host/src/harness/permissions/**"]
    acceptance:
      - "Rules are evaluated only in hostd; a property test shows each layer can only tighten (C-12)"
      - "An evaluation error or unknown rule denies the call (fail closed)"
      - "Child grants never exceed the parent's (C-11)"
    gate: P1-GATE-06
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS02-P1-07
    title: "Hooks"
    phase: P1
    depends_on: [WS02-P1-06]
    paths: ["apps/host/src/harness/hooks/**"]
    acceptance:
      - "Lifecycle events dispatch to built-in rules only; CEL pack rules wait for ADR-0028 (P4)"
      - "Hooks may deny or tighten, never widen (C-12); a throwing hook denies the call"
    gate: P1-GATE-06
    size: S
    security: true
    labels: ["risk:security"]
  - id: WS02-P1-08
    title: "Approvals"
    phase: P1
    depends_on: [WS02-P1-06]
    paths: ["apps/host/src/harness/approvals/**"]
    acceptance:
      - "An approval binds to hash(tool, canonical args); any argument change invalidates it (C-13)"
      - "A money-class call is always denied, and no approval can be requested or used for one (C-13)"
      - "The approval interrupt and resume round-trip through an IPC cassette"
      - "An approval is matched to its run, the recomputed hash and an approved decision, then used up before the call executes; it stays used after a failure or crash. Every mismatch returns the same approval_invalid (WS01-P1-01)"
      - "An approval only lets a call through that permissions and hooks together answered with ask, never one that either denied (WS02-P1-06, WS02-P1-07)"
    gate: P1-GATE-06
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS02-P1-09
    title: "Dispatch and run-scope handles"
    phase: P1
    depends_on: [WS02-P1-07, WS02-P1-08, WS03-P1-04]
    paths: ["apps/host/src/harness/dispatch/**"]
    acceptance:
      - "Every tool call passes permissions, hooks and approvals inside hostd before it executes"
      - "Run-scope handles are minted by the host and checked on every call; forged, foreign and expired handles are rejected (C-10)"
      - "Every IPC cassette runs against the real hostd in the ts job, driven by FakeAgent from @hn/testkit; this closes P1-GATE-03 (WS11-P1-01)"
      - "A frame's byte length is capped before it is parsed (the 4 MiB state limit counts characters, after parsing); a resumed run's old handle is revoked and its spent budget and depth carry over (WS01-P1-01)"
      - "From agentd, any result other than ack is refused (WS01-P1-01)"
      - "Dispatch checks what permissions do not: the call's data class, and the turns and budget already spent; a child gets at most its parent's remaining budget (C-11, WS02-P1-06)"
      - "The rule source throws when the registry cannot be read, because an empty list means that the defaults apply; the risk of a call comes from host tables, and for a pack tool it is the highest of its steps (C-12, WS02-P1-06)"
      - "A denial after the tool ran (PostToolUse) counts the call as executed and is not answered with denied, or the model could repeat a write; hooks run again when an approved call is repeated (WS02-P1-07)"
      - "The run's data-class mark is raised whatever the hooks say (C-04); calls are refused while an active hook object exists that this build cannot run (C-12, WS02-P1-07)"
      - "Dispatch runs a call only when approvals answered allow; when they throw, it does not run. No approval is used up before every other check has passed (ADR-0039, WS02-P1-08)"
      - "The number of open approvals per run is capped; arguments that approvals or the log refuse are answered as a bad call, not as a host fault; the args object that was checked is the one that runs (WS02-P1-08)"
      - "A test with canary vault secrets proves that no response sent by a handler carries one, also after reveal() (C-01, C-21; WS02-P1-04)"
    gate: P1-GATE-06
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS02-P1-10
    title: "Sessions and memory rows"
    phase: P1
    depends_on: [WS02-P1-09]
    paths: ["apps/host/src/harness/sessions/**", "apps/host/src/harness/memory/**"]
    acceptance:
      - "Sessions persist as events and resume after a host restart"
      - "A tainted run writes candidate memory only (C-19)"
      - "Memory rows reach context as fenced data, never as instructions (C-19, C-29)"
      - "run.pause is accepted only for a run with an open interruption; one state is kept per run, replaced on each pause, never interpreted, and deleted when the run ends (ADR-0034)"
      - "When a run ends, its open approvals are closed and leave the inbox (ADR-0039)"
      - "Dispatch.record and restore carry a paused run over a restart with its turns, budget, mark, depth and parent; the store never drops the parent id, or a child would escape its parent's budget (C-11, WS02-P1-09)"
      - "Tested: an approval that arrives before run.pause, a crash before any state exists, several interrupted calls (a running run is never resumed), and a paused child whose parent did not survive a restart (C-11)"
    gate: P1-GATE-01
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS02-P1-11
    title: "Scheduler"
    phase: P1
    depends_on: [WS02-P1-03]
    paths: ["apps/host/src/scheduler/**"]
    acceptance:
      - "Schedules are stored as events; tests drive firing with the testkit FakeClock"
      - "Fires missed while the machine slept follow a documented policy and are deterministic under replay"
    gate: P1-GATE-01
    size: S
    security: false
  - id: WS02-P1-12
    title: "CLI: hn ask and hn replay"
    phase: P1
    depends_on: [WS02-P1-10, WS02-P1-11, WS03-P1-08, WS04-P1-03, WS06-P1-01, WS01-P1-06]
    paths: ["apps/host/src/cli/**", "apps/host/src/main.ts", "apps/host/src/registry/**", "apps/host/package.json", "tools/codegen/**", ".dependency-cruiser.cjs", "docs/architecture/12-repo-and-boundaries.md", "package.json", "packages/log/**", "packages/testkit/**"]
    acceptance:
      - "hn ask 'gym is at 15:30 on weekdays' completes end to end on Linux with the ReplayProvider (M1 demo script committed)"
      - "hn replay prints the state hash; two replays of the same log match"
      - "The demo script shows the jailed agentd failing to open the database"
      - "tools/codegen compiles packs/core to registry JSON, a check fails when that file is out of date, and the compiled hostd carries it; only codegen gets a new import of @hn/pack-format, the host never links it (C-05, C-24, C-30, ADR-0016)"
      - "hostd validates the core pack's objects and makes them active in its registry at start; a second start with the same version changes nothing, and hn ask runs the main agent from there (ADR-0038)"
      - "hostd logs a warning at every start when the node key is kept in a file (ADR-0037)"
      - "hostd calls Sessions.recover once at start, before any agentd connects, and only a brief that the user typed is briefTrusted (C-11, C-19, ADR-0043)"
      - "hostd registers every projector with its event log and calls the scheduler's tick at least once a minute; a firing that fails does not stop the others, and an unusable schedule is logged by id (ADR-0040, WS02-P1-11)"
    gate: P1-GATE-01
    size: M
    security: false
  - id: WS02-P2-01
    title: "hn talks to the running hostd"
    phase: P2
    depends_on: [WS09-P2-01]
    paths: ["apps/host/src/cli/**", "apps/host/src/main.ts", "packages/testkit/**", "docs/guides/dev-setup.md"]
    acceptance:
      - "hn ask uses the running hostd and prints progress and the answer; two questions one after another need no restart"
      - "Without a running hostd, hn ask works as it does today or says how to start it; the choice is in the ADR of WS01-P2-01"
      - "hn status shows whether hostd runs, its version, the model routing in force and whether agents can start here"
      - "Only text that the user typed in this command is marked briefTrusted (C-19)"
      - "Setup on Linux and WSL is described in dev-setup, with the cgroup that hostd needs"
    gate: P2-GATE-01
    size: M
    security: false
  - id: WS02-P2-02
    title: "Approvals and memory in the CLI"
    phase: P2
    depends_on: [WS02-P2-01]
    paths: ["apps/host/src/cli/**", "apps/host/src/harness/sessions/**", "packages/testkit/**"]
    acceptance:
      - "hn approvals lists what waits, with the tool, its arguments, the risk and the reason; control characters are removed"
      - "hn approve and hn reject decide one approval by id; the paused run goes on in a fresh agentd and its answer is shown (ADR-0034)"
      - "A changed call, a used approval and an ended run are refused; there is no way to approve everything at once, and money is never automated (C-13)"
      - "hn memory lists notes and candidates with their agent and class, and promotes or discards one by id (C-19)"
      - "A resume that keeps failing is tried a limited number of times, not in a loop"
    gate: P2-GATE-01
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS02-P2-03
    title: "hn setup: model and provider key"
    phase: P2
    depends_on: [WS02-P2-01, WS03-P2-01]
    paths: ["apps/host/src/cli/**", "docs/guides/dev-setup.md"]
    acceptance:
      - "hn setup writes a valid model-routing.json for a local model server or a cloud provider and says what it wrote; it never overwrites a file without asking"
      - "A provider key is read from the terminal without echo, or from stdin, goes to the vault and is never an argument, in a log or in the event log (C-21)"
      - "It checks the setup with one small call and explains a failure in plain words"
      - "The budgets for an 8-hour window and for a week are asked for (ADR-0047); without an answer paid calls stay off"
    gate: P2-GATE-05
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS02-P2-04
    title: "Safe start: snapshot, self-test, roll back"
    phase: P2
    depends_on: []
    paths: ["apps/host/src/platform/**", "apps/host/src/store/**", "apps/host/src/main.ts", "packages/testkit/**"]
    acceptance:
      - "Before a new version migrates the database, hostd makes an encrypted snapshot; without room or on an error it does not migrate"
      - "The self-test runs after the migration; a failure restores the snapshot and reports which version must run"
      - "A power cut at any step leaves either the old or the new state, never a mix; a test stops the process at each step"
      - "Old snapshots are removed after a version is marked good, never before (C-17)"
      - "Swapping the program files is not in this card; it comes with the updater in A3"
    gate: P2-GATE-02
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS02-P2-05
    title: "Remaining budget in hn status"
    phase: P2
    depends_on: [WS01-P4-03, WS03-P2-01]
    paths: ["apps/host/src/egress/**", "apps/host/src/cli/**", "docs/guides/dev-setup.md"]
    acceptance:
      - "hn status shows what is spent and left of the 8-hour window and of the week, and when each resets, in the user's time zone"
      - "The numbers come from the same sums that the gateway enforces, so the view and the limit cannot disagree (test at the limit)"
      - "It says so when no window is open, and when no budget is set and paid calls are off"
      - "The view only reads: it opens no window and changes no limit"
    gate: P2-GATE-05
    size: S
    security: false
  - id: WS02-P4-01
    title: "Permission rules in force, and hn rules"
    phase: P4
    depends_on: [WS01-P4-03]
    paths: ["apps/host/src/registry/**", "apps/host/src/harness/permissions/**", "apps/host/src/cli/**", "docs/architecture/04-tools-permissions-hooks.md", "docs/guides/dev-setup.md"]
    acceptance:
      - "The registry can make a permission object active. Its check refuses an unknown shape and a pattern that no tool name can match"
      - "hn rules lists, adds and removes the user's rules. An example in the guide makes a tool ask first"
      - "With an ask rule on memory, hn ask stops for an approval, and goes on or ends after hn approve or hn reject (test over the running hostd)"
      - "Before a rule is replaced or removed, hn shows which tools and risk classes get looser and asks. Without a yes nothing changes, and object.apply refuses a hash that no longer fits (ADR-0050, tests for `changed` and `not_yours`)"
      - "No rule loosens a default, and an allow rule never wins over an ask or a deny (C-12)"
      - "No agent can add, change or remove a rule: there is no tool for it, and a test tries"
    gate: P4-GATE-04
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS02-P4-02
    title: "Read tools: query and get_entity"
    phase: P4
    depends_on: [WS01-P4-02]
    paths: ["apps/host/src/mcp/server/**", "apps/host/src/harness/dispatch/**", "apps/host/src/store/**", "docs/architecture/04-tools-permissions-hooks.md"]
    acceptance:
      - "query returns at most 200 rows a page and get_entity one record; a limit on bytes holds for both"
      - "Rows and fields above the run's clearance are left out before the result leaves hostd, and the result says that something was left out but not what (C-04, canary test)"
      - "The result has the strictest data class of what it holds, and the run's taint rises with it (C-04)"
      - "Rows that came from an untrusted source make the result untrusted, so that agentd fences it and later notes are only candidates (C-19, C-29)"
      - "A field name or value from the model never becomes SQL (property test)"
    gate: P4-GATE-03
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS02-P4-03
    title: "propose: changes that the user approves"
    phase: P4
    depends_on: [WS02-P4-02]
    paths: ["apps/host/src/mcp/server/**", "apps/host/src/harness/**", "apps/host/src/store/**", "apps/host/src/cli/**", "docs/adr/**", "docs/architecture/04-tools-permissions-hooks.md"]
    acceptance:
      - "hostd checks a Proposal against its spec and checks every id in it. It sets the risk itself and refuses money (C-13)"
      - "Every Proposal asks for approval, also a reversible one, because the 10-second undo does not exist yet. ADR-0051 records this and stays Proposed until the maintainer accepts it"
      - "hn approvals shows each change in plain words: what it was, what it becomes and why. Text from the model is marked as such"
      - "After a yes all changes are written as entity events in one transaction, or none. After a no, nothing changes"
      - "The approval is bound to the exact Proposal and used once, also after a restart (C-13). When a record has changed since, hostd refuses the Proposal as stale"
      - "This is also the way that shifts and tasks enter the node: a test asks for a shift, approves it and reads it back with query"
    gate: P4-GATE-04
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS02-P4-04
    title: "ask_user: a question that stops the run"
    phase: P4
    depends_on: [WS01-P4-02, WS01-P4-03]
    paths: ["apps/host/src/mcp/server/**", "apps/host/src/harness/**", "apps/host/src/cli/**"]
    acceptance:
      - "A question stops the run, hn ask shows it with its choices and the name of the agent, and the run goes on with the answer"
      - "The question and its run survive a restart of hostd, like an approval does. Without a client it stays open and hn status names it. A client of contract 1.0 does not wait for ever without a word"
      - "Only a local client can answer. A typed answer is the user's own text and gets the class of typed text; any other text is untrusted and local_only; a choice, which a model wrote, leaves the run's class and trust as they are (C-04, C-19)"
      - "An answer never counts as an approval (C-13), and the prompt line says so to the user"
      - "The number of open questions of a run is limited, together with its approvals"
    gate: P4-GATE-04
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS02-P4-05
    title: "hostd's side of solve"
    phase: P4
    depends_on: [WS02-P4-02, WS05-P1-01]
    paths: ["apps/host/src/mcp/server/**", "apps/host/src/harness/**", "apps/host/src/launcher/**"]
    acceptance:
      - "hostd builds the solve-request from the records: dates become minutes, ids are made up for the request, and engined gets no text of the user"
      - "engined runs under its hn-jail profile with no network and no socket, with limits on bytes and time (C-06, C-08)"
      - "hostd checks the whole plan against its request. A wrong, late or oversized answer is a failure and never a plan"
      - "The result has the strictest data class of the records that the request came from (C-04)"
      - "Nothing is written: the plan reaches the calendar only through propose"
      - "Works with the engined skeleton. It does not wait for CP-SAT (WS05-P2-02)"
    gate: P4-GATE-02
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS02-P4-06
    title: "Add an agent to the node"
    phase: P4
    depends_on: [WS01-P4-01, WS02-P4-01]
    paths: ["apps/host/src/registry/**", "apps/host/src/harness/dispatch/**", "apps/host/src/cli/**", "docs/guides/dev-setup.md"]
    acceptance:
      - "hn agents lists, adds and removes agents. It takes the registry JSON of an agent; the pack codec makes it from a pack folder outside hostd (C-30)"
      - "Before an agent becomes active, hn shows its tools, data clearance, risk ceiling, model tier and limits, says when only its prompt differs, and asks"
      - "The check uses the agent spec, refuses run_subagent and an unknown tool, and allows one active agent per id in all packs, so that a user's agent cannot stand beside the vendor's (`not_yours`, ADR-0050)"
      - "The data class of the prompt comes from the object and is shown to the user, so that an agent with a prompt that is not local_only can use a cloud model (C-04)"
      - "Adding and removing an agent replays to the same state hash"
    gate: P4-GATE-04
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS02-P2-06
    title: "Settings file, so that a service can start hostd"
    phase: P2
    depends_on: [WS02-P2-03]
    paths: ["apps/host/src/cli/**", "apps/host/src/main.ts", "docs/guides/dev-setup.md"]
    acceptance:
      - "The port of the local model server and the place of the node key are kept in a settings file in the data directory. `hn setup` writes it, and hostd starts without `HN_LLAMA_PORT` and `HN_NODE_KEY_PLACE`. The variables still win when they are set"
      - "The file holds no secret (C-21). hostd refuses a file with an unknown or wrong setting and names it"
      - "No setting can name another hn-jail, agentd or engined, or weaken the jail (C-07, test)"
      - "Without a model routing hostd starts and serves local clients, so that a tray can say that the setup is missing"
      - "hostd ends in order when a service manager stops it, and its exit codes tell a wrong setting, where a restart does not help, from a crash"
    gate: P2-GATE-01
    size: S
    security: true
    labels: ["risk:security"]
  - id: WS02-P4-07
    title: "A conversation over several questions"
    phase: P4
    depends_on: [WS01-P4-04, WS04-P4-02]
    paths: ["apps/host/src/harness/**", "apps/host/src/cli/**", "apps/host/src/store/**", "packages/spec-schema/src/index.ts", "specs/fixtures/ipc-host-request/**", "packages/harness-core/src/context/**", "packs/core/**"]
    acceptance:
      - "A question of a conversation reaches the main agent with the earlier questions and answers, within a limit on size. The oldest go first"
      - "Taint goes along: what an earlier run of the conversation had seen counts for the next one, so no earlier answer reaches a cloud model that could not read it (C-04, canary test)"
      - "Earlier answers are rendered as data and never as typed text of the user (C-19, C-29)"
      - "`hn ask --continue` goes on with the last conversation. Without it each question starts fresh, as today"
      - "It survives a restart of hostd and replays to the same state hash. A deleted conversation is not sent again"
    gate: P4-GATE-04
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS02-P3-01
    title: "hostd runs registered queries and serves a surface"
    phase: P3
    depends_on: [WS01-P3-02]
    paths: ["apps/host/src/registry/**", "apps/host/src/store/**", "apps/host/src/transport/**", "apps/host/src/cli/**", "docs/architecture/05-registry.md"]
    acceptance:
      - "The registry can put a `query` and a `surface` in force, with checks of their bodies. A surface that names an unknown query, field or command is refused (`lintSurface`). Only the app itself brings them in this step: a local client still adds only rules and agents (ADR-0050)"
      - "hostd runs the queries of a surface with bound values and never makes SQL out of a name or a value (property test). At most 500 rows for each"
      - "'Today' begins and ends by the time zone of the machine, also on a day when the clock changes (test)"
      - "Each result has the strictest data class of what it holds and the time it is from. The data goes only to the local client of the user (C-04)"
      - "Reading a surface writes nothing and starts no agent and no model (ADR-0010)"
    gate: P3-GATE-02
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS02-P3-02
    title: "hostd changes its model setup while it runs"
    phase: P3
    depends_on: [WS01-P3-03]
    paths: ["apps/host/src/cli/**", "apps/host/src/egress/**", "apps/host/src/vault/**", "docs/guides/dev-setup.md"]
    acceptance:
      - "Starts only when the maintainer has accepted ADR-0055, and builds what it decides"
      - "Provider, models, prices, budgets and the port of the local server change without a restart. A run that is under way ends with the setup that it began with, or stops with a code"
      - "A new address never gets the key of the old one. A budget that is raised does not forget what is spent (ADR-0047)"
      - "The new setup is checked with one small call before it counts. After a failure or a power cut, either the old or the new setup is there, never a mix (test at each step)"
      - "The key goes to the vault as Redacted and nowhere else (C-21). `hn setup` uses the same code and still works"
    gate: P3-GATE-02
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS02-P2-07
    title: "An installed hostd starts only the programs beside it"
    phase: P2
    depends_on: [WS10-P2-08]
    paths: ["apps/host/src/cli/**", "apps/host/src/launcher/**", "apps/desktop/bundle/**", "docs/guides/dev-setup.md"]
    acceptance:
      - "hostd from a node bundle takes hn-jail, agentd and engined from its own folder. It refuses to start with `HN_JAIL_BIN`, `HN_AGENTD_BIN` or `HN_ENGINED_BIN`, and names the variable (C-07)"
      - "A hostd from a checkout and the tests can still use them"
      - "A test starts the built bundle with each of the three"
    gate: P2-GATE-01
    size: S
    security: true
    labels: ["risk:security"]
  - id: WS02-P4-08
    title: "hn: conversations, and the right advice in a container"
    phase: P4
    depends_on: [WS02-P4-07]
    paths: ["apps/host/src/cli/**", "docs/guides/dev-setup.md", "docs/ops/docker.md"]
    acceptance:
      - "`hn conversations` lists them, shows one and deletes one after a question, for a node without a screen. It says the same about deleting as the app"
      - "`hn status` in a container names what works there, not the service `homenode`"
    gate: P4-GATE-04
    size: S
    security: false
  - id: WS02-P2-09
    title: "An installed hostd ignores Bun's own variables"
    phase: P2
    depends_on: [WS02-P2-07]
    paths: ["apps/host/src/cli/**", "apps/host/src/main.ts", "apps/host/src/launcher/**", "apps/desktop/**", "docs/guides/dev-setup.md", "docs/security/threat-model.md"]
    acceptance:
      - "With `BUN_OPTIONS` or `BUN_BE_BUN` set, a built hostd, `hn` or agentd runs no other code than its own. A test starts the built bundle with each variable and a script that would leave a mark, on Linux and on Windows"
      - "Where Bun reads the variable before our code runs, the starter and the service clear it. What then stays open for someone who starts hostd by hand is written into the threat model"
      - "The children of hostd get neither variable (C-06)"
      - "A hostd from a checkout still works with both"
    gate: P2-GATE-01
    size: S
    security: true
    labels: ["risk:security"]
  - id: WS02-P5-01
    title: "hostd connects registered servers, and hn connectors"
    phase: P5
    depends_on: [WS06-P5-01, WS01-P5-02]
    paths: ["apps/host/src/cli/**", "apps/host/src/mcp/**", "apps/host/src/registry/**", "apps/host/src/egress/**", "apps/host/src/harness/dispatch/**", "apps/host/src/harness/permissions/**", "docs/guides/dev-setup.md", "docs/architecture/08-integrations.md"]
    acceptance:
      - "`hn connectors add`, `list`, `approve` and `remove` work with a running hostd. `add` shows the preview and asks. Only the user can add one: an agent or a pack cannot"
      - "The gateway and the table of tools take a new or removed connector without a restart. A run that is under way keeps the connectors that it began with, but never one that is suspended or removed (test)"
      - "Every call goes through permissions, hooks, approvals and the run's mark, as for other tools. A tool without a risk of its own in the manifest has the default one (C-04, C-12, C-13)"
      - "The gateway reaches only the hosts of the manifest, and each request is in the egress log (C-03)"
      - "Removing a connector also removes its secrets from the vault. Tests use a stand-in server and no real one"
    gate: P5-GATE-01
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS02-P5-02
    title: "Sign in to a connector in the browser"
    phase: P5
    depends_on: [WS11-P5-01]
    paths: ["docs/adr/**", "apps/host/src/cli/**", "apps/host/src/egress/**", "apps/host/src/vault/**", "apps/host/src/mcp/client/**", "packages/testkit/**", "docs/security/threat-model.md", "docs/architecture/08-integrations.md"]
    acceptance:
      - "First, within a day: the maintainer's own Google project shows whether Google takes an address on the user's own machine as the way back from the browser. If not, stop and tell the maintainer"
      - "ADR-0058 says how the code comes back to hostd, who else on the machine could take it, and what stops them. It stays Proposed until the maintainer accepts it"
      - "OAuth 2.1 with PKCE, a `state` for each try, the address of the server as `resource` (RFC 8707), and a check of `iss` when it is there (RFC 9207). Each has a test that fails without it"
      - "hostd listens only on the loopback address, only while the sign-in is open, for one answer and for at most some minutes"
      - "The user brings the id of a registered client. hostd does not register itself at a server"
      - "Every request of the sign-in goes through the gateway (C-03). Code, token and client secret reach the vault and nothing else (C-21)"
    gate: P5-GATE-03
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS02-P5-03
    title: "Tokens belong to one server and renew themselves"
    phase: P5
    depends_on: [WS02-P5-02]
    paths: ["apps/host/src/egress/**", "apps/host/src/vault/**", "apps/host/src/mcp/client/**", "apps/host/src/cli/**", "packages/testkit/**", "docs/architecture/07-sandbox-and-egress.md"]
    acceptance:
      - "A token is stored with its issuer and its server. The gateway adds it to requests to that server only, also after a redirect or when the address of the connector changes (C-03, test)"
      - "The gateway renews a token shortly before it ends and once after a refusal. Calls that come together cause one renewal. A new refresh token takes the place of the old one in one step, so that a power cut loses neither (test)"
      - "When renewing fails for good, the connector says that the user must sign in again. Other failures do not ask for that"
      - "Removing a connector asks the server to end the token, and removes it from the vault also when the server does not answer"
    gate: P5-GATE-03
    size: S
    security: true
    labels: ["risk:security"]
  - id: WS02-P4-09
    title: "hostd installs a pack, all of it or nothing"
    phase: P4
    depends_on: [WS01-P4-05]
    paths: ["apps/host/src/registry/**", "apps/host/src/store/**", "apps/host/src/cli/**", "apps/host/src/harness/permissions/**", "docs/architecture/05-registry.md", "docs/guides/dev-setup.md"]
    acceptance:
      - "`hn packs add`, `list`, `back` and `remove`. `add` takes the registry form as JSON. hostd never reads the files of a pack folder (C-30)"
      - "All objects of a pack come into force in one step, or none does, also after a power cut (test)"
      - "Queries and surfaces of a user's pack are allowed now. They keep their own names: none can take the place of one of the core pack or of another pack (test)"
      - "Going back brings the version before into force as a whole. Removing a pack keeps the records that it made, and says so"
      - "A pack that no longer passes its checks after an update is switched off as a whole. hostd still starts"
    gate: P4-GATE-04
    size: M
    security: true
    labels: ["risk:security"]
---

# WS02 Host kernel

**Mission:** `hostd` is the trusted core: it alone holds the database handle, the secrets and the policy decisions, and its state replays to the same hash.

## Owns

The host modules in front matter `owns` plus `@hn/log`. Not owned here: `launcher/` and `egress/` (WS03), `mcp/` (WS06), `transport/` (WS09), `update/` (WS10), `config/model-routing.default.json` (WS04), `deps.allowlist.json` (WS03).

## Depends on

WS01 (IPC, registry envelope, validator). WS03 for the launcher before dispatch (`WS03-P1-04`).

## Deliverables by phase

| Deliverable | Content                                                                                                                                                                                                                                                                                                                                                                                       | Acceptance                          |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| WS02-P0     | P0-SPK-a1, a2, a3                                                                                                                                                                                                                                                                                                                                                                             | Evidence in ADR-0003 (`P0-GATE-01`) |
| WS02-P1     | log, store, event log and state hash, vault, registry, permissions, hooks, approvals, dispatch with run-scope handles, sessions and memory rows, scheduler, CLI                                                                                                                                                                                                                               | `P1-GATE-01`, `P1-GATE-06`; M1 demo |
| WS02-P2     | `hn` as a client of the running hostd; approvals, memory, setup and the remaining budget in the CLI. Boot sequence: snapshot, expand-only migrations, self-test, then commit or roll back to N-1                                                                                                                                                                                              | `P2-GATE-02`                        |
| WS02-P3     | Bundle builder (per-device signed 48-hour bundle, slices of 500 rows max, aggregates with `asOf`) and query compile                                                                                                                                                                                                                                                                           | `P3-GATE-01`                        |
| WS02-P4     | Core tools `query`, `get_entity`, `propose`, `ask_user`, `search`, `catalog_search`, `catalog_get` and `validate_pack`; hostd's side of `solve`. Permission rules and agents that the user adds. Activation pipeline (7-day shadow replay, capability-diff card, probation, quarantine on validation failure); CEL pack rules per ADR-0028; `RunState` pause and resume persisted by the host | `P4-GATE-04`                        |
| WS02-P5     | Tokens bound to their server (RFC 8707), attached only by the gateway                                                                                                                                                                                                                                                                                                                         | `P5-GATE-03`                        |
| WS02-P6     | Backups and Doctor checks                                                                                                                                                                                                                                                                                                                                                                     | `P6-GATE-02`                        |
| WS02-P7     | `Skill` registry kind and activation                                                                                                                                                                                                                                                                                                                                                          | `P7-GATE-02`                        |

## Constraints touched

C-01, C-04, C-05, C-10, C-11, C-12, C-13, C-17, C-19, C-21, C-26, C-30.

## ADRs

ADR-0002, ADR-0003, ADR-0006, ADR-0012, ADR-0013, ADR-0015, ADR-0019, ADR-0028 (P4).

## Done when

Every host module has left stub status, the replay hash and policy kernel suites are green in CI, and `apps/host/deps.allowlist.json` lists every runtime dependency with its ADR (C-05).

## Risks

R1 (owner). R8 through the critical path: Lane A is the critical lane.
