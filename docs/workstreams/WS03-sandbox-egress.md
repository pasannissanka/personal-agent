---
id: WS03
title: "Sandbox & egress"
lead_lens: "Warden"
reviewers: [sandbox-reviewer, boundary-reviewer]
owns:
  - "crates/hn-jail/**"
  - "apps/host/src/launcher/**"
  - "apps/host/src/egress/**"
  - "apps/host/deps.allowlist.json"
  - "tools/egress-audit/**"
  - ".dependency-cruiser.cjs"
  - ".github/sensitive-paths.txt"
  - "CONSTRAINTS.md"
  - "SECURITY.md"
  - "docs/security/**"
depends_on: [WS01, WS02]
phases: [P0, P1, P2, P4, P5, P6, P7]
tasks:
  - id: WS03-P0-01
    title: "P0-SPK-c hn-jail feasibility"
    phase: P0
    depends_on: [WS00-P0-01]
    paths: ["spike/**"]
    acceptance:
      - "On branch spike/w1-host-runtime (never merged): minimal Seatbelt and bwrap+Landlock profiles start a child"
      - "The child cannot read ~/.ssh and cannot open any socket except the proxy's; each check reported with its CI run URL"
      - "Any missing primitive on a runner (for example the Ubuntu AppArmor user-namespace restriction) is recorded, and the child does not start (C-07)"
    gate: P0-GATE-01
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS03-P0-02
    title: "Boundary rules live with failing fixtures"
    phase: P0
    depends_on: [WS10-P0-01]
    paths: [".dependency-cruiser.cjs", "biome.json", "tools/repo-guard/fixtures/**", "CONSTRAINTS.md"]
    acceptance:
      - "Every C-NN rule in .dependency-cruiser.cjs has a deliberate-violation fixture that makes pnpm boundaries fail"
      - "Every Biome restricted import or global listed in CONSTRAINTS.md has a fixture that makes pnpm lint fail"
      - "bun: module matching checked; where dependency-cruiser cannot match by bare name, the Biome rule is the enforcement and CONSTRAINTS.md says so"
    gate: P0-GATE-05
    size: M
    security: true
    labels: ["risk:security"]
    agent_ready: true
  - id: WS03-P0-03
    title: "Depcruise hardening from the WS03-P0-02 review"
    phase: P0
    depends_on: [WS03-P0-02]
    paths:
      - ".dependency-cruiser.cjs"
      - "tools/repo-guard/**"
      - "CONSTRAINTS.md"
      - "docs/workstreams/WS03-sandbox-egress.md"
      - "docs/plan/STATUS.md"
    acceptance:
      - "TEST_OR_CONFIG_FILE matches only *.test/*.spec files, __tests__/, and the package-root test/, fixtures/ and *.config.* files; a product file under src/fixtures/, src/test/ or named src/*.config.ts gets no C-05, C-06 or C-30 exemption"
      - "Violation and control fixtures in tools/repo-guard/fixtures/boundaries/depcruise/tree prove both sides"
      - "A repo-guard check fails when code or config outside tools/repo-guard references repo-guard/fixtures (the tree that pnpm boundaries and Biome exclude), with bad and good fixtures"
    gate: P0-GATE-05
    size: S
    security: true
    labels: ["risk:security"]
    agent_ready: true
  - id: WS03-P0-04
    title: "Biome plugins close the boundary lint gaps"
    phase: P0
    depends_on: [WS03-P0-02]
    paths:
      - "biome.json"
      - "tools/repo-guard/biome-plugins/**"
      - "tools/repo-guard/fixtures/boundaries/**"
      - "tools/repo-guard/src/boundary-fixtures.test.ts"
      - "tools/repo-guard/AGENTS.md"
      - "CONSTRAINTS.md"
    acceptance:
      - "Bun.spawn, Bun.spawnSync and Bun.$ fail pnpm lint everywhere outside apps/host/src/launcher, including egress, store, vault, the agentd host socket and the llm transport (C-06)"
      - "globalThis, global and self access to fetch, WebSocket and Bun in apps/host/src fails pnpm lint with the same exemptions as noRestrictedGlobals, including destructured, indexed and aliased forms (C-01, C-03)"
      - "Each plugin has violating fixtures and a control in each exempt directory; boundary-fixtures.test.ts fails on an unregistered, erroring or uncovered plugin, and on plugin scopes that drift from CONSTRAINTS.md or the noRestrictedGlobals exemptions"
      - "The CONSTRAINTS.md Known gaps paragraph lists only what lint still cannot see"
    gate: P0-GATE-05
    size: S
    security: true
    labels: ["risk:security"]
  - id: WS03-P1-01
    title: "Jail profiles as data"
    phase: P1
    depends_on: [WS00-P0-03, WS01-P0-04]
    paths: ["crates/hn-jail/profiles/**", "crates/hn-jail/src/**"]
    acceptance:
      - "Profiles for agentd, engined and stdio MCP servers are data files with golden tests"
      - "The engined profile has no network (C-08)"
      - "The profile parser rejects unknown keys"
      - "Profiles are chosen by hostd policy only; no environment variable selects, loosens or breaks a profile (P0-SPK-c review)"
      - "The macOS agentd profile starts from P0-SPK-c variant a and narrows it; file-read-metadata is scoped, never global (a global grant lets a child stat ~/.ssh/id_*)"
    gate: P1-GATE-05
    size: S
    security: true
    labels: ["risk:security"]
  - id: WS03-P1-02
    title: "Linux backend, fail closed"
    phase: P1
    depends_on: [WS03-P1-01]
    paths: ["crates/hn-jail/src/**"]
    acceptance:
      - "bwrap+Landlock backend applies a profile; a missing bwrap, Landlock or user namespace stops the child from starting (C-07)"
      - "HN_DEV_UNJAILED is refused when CI=true"
      - "A seccomp filter limits socket() to AF_UNIX and denies the listed syscalls, as docs/architecture/07-sandbox-and-egress.md specifies"
      - "The Landlock ABI floor is chosen and recorded after checking the arm64 and Raspberry Pi kernels (ABI 6 adds abstract-socket and signal scoping)"
      - "One C-07 refusal test per primitive: bwrap missing, user namespaces blocked, Landlock below the floor, Landlock partially enforced"
      - "Jail status is reported on a launcher-owned channel (status fd or typed exit before exec), never the child's stdout or a shared exit code; every error is a typed refusal, no panics"
      - "The user-namespace refusal names the fix: a narrow AppArmor profile on the hn-jail bwrap path that moves the child into a restricted profile, never flags=(unconfined)"
      - "jail job green on Linux"
    gate: P1-GATE-05
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS03-P1-03
    title: "macOS backend"
    phase: P2
    depends_on: [WS03-P1-01]
    paths: ["crates/hn-jail/src/**"]
    acceptance:
      - "Seatbelt backend applies the same profiles; a profile it cannot express stops the child (C-07)"
      - "One C-07 refusal test each for sandbox-exec missing and a profile error"
      - "The profile denies all network-outbound; the child reaches the host only through its inherited socket fd"
      - "jail job green on the macOS runner"
      - "Memory, process and CPU limits are enforced outside the child without cgroups, or the launch is refused (C-07, C-08, ADR-0041)"
      - "The grants a manifest takes away, the secrets of a server and pipes for its stdio work as on Linux, or the launch is refused (C-07, C-08, WS03-P1-09)"
      - "The boundary suite (`apps/host/src/launcher/boundary.bun.test.ts`) passes on macOS with the real children, and nightly runs it there (WS03-P1-07)"
    gate: P2-GATE-06
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS03-P1-04
    title: "Launcher and per-child sockets"
    phase: P1
    depends_on: [WS03-P1-02, WS01-P1-01]
    paths: ["apps/host/src/launcher/**", "mise.toml", ".github/workflows/ci.yml"]
    acceptance:
      - "Children spawn only through the launcher and hn-jail (C-06; dependency-cruiser rule passes)"
      - "One socket per child; the host identifies the caller by socket, never by a claim in the message (C-09)"
      - "Each child gets a pre-connected socketpair fd, not a pathname socket; no directory is bind-mounted for IPC (P0-SPK-c review)"
      - "Child environment is allowlisted; no token or key reaches the child (C-01)"
      - "$SELF and $TMP come only from directories the launcher owns, outside the data directory; any other path (for example ~/.ssh) refuses the launch, with a test (WS03-P1-01 review)"
      - "A child whose profile has network none gets no socket fd, with a test (C-08)"
      - "A child counts as started only after the status line on descriptor 3 says so; no line, a refusal or an unknown line means that the launch failed, and the exit code is never used for this (crates/hn-jail/README.md, C-07)"
      - "The pinned Bun starts inside the jail. Bun 1.4.4 aborts without /proc/self/maps, which no profile grants; Bun 1.5.0 does not need it. Either move the pin or widen the profile with an ADR (C-08, WS03-P1-02)"
      - "$SELF and $TMP have parents with mode 0700 that no child can write, and hold no socket; hostd never follows a symlink a child left in $TMP (C-08)"
      - "Child stdio is pipes or /dev/null, never a terminal, a socket or another hostd descriptor (C-03, C-09)"
      - "A child cannot read <database>.key* (drafts included), /run/secrets or $CREDENTIALS_DIRECTORY, tested in the real jail (ADR-0037)"
      - "The launcher waits for the status line with a timeout; on timeout it kills the process group, closes its socket end and removes the directories (C-06, C-07)"
      - "Only agentd and engined can be launched; the kinds with a manifest come with their limits in WS03-P1-09"
      - "No token or user content in child arguments, which the host's process list shows; the launcher calls only `hn-jail run`, never `inner` (C-01, C-07, C-21)"
    gate: P1-GATE-02
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS03-P1-05
    title: "Egress gateway and audit log"
    phase: P1
    depends_on: [WS02-P1-01, WS02-P1-04, WS01-P1-04]
    paths: ["apps/host/src/egress/**", "apps/host/deps.allowlist.json"]
    acceptance:
      - "/llm/* and /mcp/* routes; no network import or global outside apps/host/src/egress (C-03 rules green)"
      - "Every outbound request is appended to the egress audit log with route, host, byte count and run ID, never the body (C-26)"
      - "Credentials are attached inside the gateway only and never returned to a caller (C-21)"
      - "Routing is loaded with validate('model-routing') and only the parsed value is used; an invalid, missing or draft file closes every cloud route (WS01-P1-04)"
      - "The endpoint text of a tier is never dialled: the local tier reaches only the host-managed llama-server; a test with a remote endpoint sees no request (C-04, WS01-P1-04)"
      - "The tier decides local or cloud and the clearance, never the provider name or the caller; a job's data class can only tighten it; a provider with no configured host and an unknown job, constructor and __proto__ included, are refused (C-04, WS01-P1-04)"
      - "/llm/v1/chat/completions takes what @hn/llm sends: x-hn-job, x-hn-tier and x-hn-run, none of which goes on to a provider; 408, 429 and 5xx mean try the next tier, any other 4xx is final; redirects are never passed back (WS04-P1-01)"
      - "The gateway sets the body's model from the tier's routing entry, whatever the caller sent; x-hn-run must be a live handle of the calling socket's child, and a missing or foreign one is refused (C-09, C-10, WS04-P1-01)"
    gate: P1-GATE-04
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS03-P1-06
    title: "Per-run taint"
    phase: P1
    depends_on: [WS03-P1-05, WS02-P1-09]
    paths: ["apps/host/src/egress/**", "apps/host/src/harness/dispatch/**", "apps/host/src/harness/sessions/**", "apps/host/src/mcp/server/**"]
    acceptance:
      - "A run's taint is the highest data class it has read; the gateway blocks egress above the route's clearance (C-04)"
      - "Property test: a local_only canary never appears in any outbound request body"
      - "Taint is restored from the host's record, never from paused state; failed content counts like ok; whether delivering state raises taint is decided and recorded (ADR-0034)"
      - "The gateway checks the run's handle, turns and budget before each model request and counts them itself; run.usage from agentd is no longer what limits a run. A call that agentd stops at once counts too, because each one costs an audit row and nothing limits their rate yet (C-10, WS02-P1-09, WS01-P1-05 review)"
      - "A subagent's brief raises its mark to its parent's; whether that may exceed the subagent's clearance is decided and recorded (C-04, C-11, WS02-P1-09)"
      - "Clearance is checked again on every fallback and offline switch, and for an inherit job against the tier of its session (C-04, WS01-P1-04)"
      - "agentd names the job of a call itself, so the data class of a job does not hold back a hostile agentd; only the run's mark and the tier do, or the run gets a fixed list of jobs (C-04, WS03-P1-05 review)"
      - "A model request that is still open when its run ends is charged to the run's ancestors; Dispatch.spend refuses an ended run today (C-11, WS02-P1-10)"
    gate: P1-GATE-04
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS03-P1-07
    title: "Boundary suite"
    phase: P1
    depends_on: [WS03-P1-04, WS03-P1-09, WS04-P1-02, WS11-P1-02]
    paths: ["crates/hn-jail/tests/**", "crates/hn-jail/src/linux.rs", "apps/host/src/launcher/**", "apps/agentd/src/jail.bun.test.ts", ".github/workflows/**", ".github/actions/linux-jail/**"]
    acceptance:
      - "The jailed agentd fails to open the database, the keychain, ~/.ssh and every socket except its own host socket"
      - "Runs in the PR jail job and nightly, on Linux x64 and arm64; nightly on macOS with WS03-P1-03, on Windows in P2"
      - "Each layer has its own negative test (Landlock only, namespaces only); probes also cover UDP, abstract Unix, raw and netlink sockets, bind, exec and /tmp"
      - "Runs with the real children (Bun agentd, a stdio MCP server) on Linux x64 and arm64, not only a static test binary; macOS follows with its backend (WS03-P1-03)"
      - "The probe (`probeBoundary`, WS11-P1-02) also plants its files under the real home and beside the data directory, not only in the temp directory; only the verdict blocked passes"
      - "On Linux the keychain is checked through a connect target for the session bus socket, because the keychain row stays unproven there (WS11-P1-02 review)"
      - "A real outbound route and IPv6 are probed too, not only this machine's own IPv4 address (C-03, WS11-P1-02 review)"
      - "From P1 exit, any PR touching apps/agentd/** or apps/host/src/mcp/** must pass this suite before merge"
    gate: P1-GATE-02
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS03-P1-08
    title: "Launcher: resource limits, cleanup and OS user"
    phase: P1
    depends_on: [WS03-P1-04]
    paths: ["apps/host/src/launcher/**", "apps/host/fixtures/launcher/**", "CONSTRAINTS.md", "docs/adr/**", "crates/hn-jail/**", ".github/workflows/ci.yml"]
    acceptance:
      - "When hostd is killed with SIGKILL, no child stays running, with a test; directories that a crash left are removed at the next start (C-06, WS03-P1-04 review)"
      - "A kill that fails for lack of permission is an error, not taken for a process that is gone; the launch does not hang (C-06, C-07, WS03-P1-04 review)"
      - "Memory, process and CPU limits of agentd and engined are enforced outside the child, with a fork bomb test; hn-jail sets none, and a child whose limits cannot be enforced is refused (C-07, C-08)"
      - "An ADR changes C-01: on Linux a child keeps the OS user of hostd, and the jail is the boundary (ADR-0041)"
      - "The launcher waits for the status line with a timeout; on timeout it kills the child's whole cgroup (a started child leaves the process group) and closes its socket end, and no child stays running (C-06, C-07)"
      - "CONSTRAINTS.md no longer calls the hn-jail tests for C-01, C-03 and C-08 stubs on Linux; C-07 stays a stub until macOS and Windows have a backend (WS03-P1-02 review)"
    gate: P1-GATE-02
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS03-P1-09
    title: "Launcher: stdio MCP servers and manifests"
    phase: P1
    depends_on: [WS03-P1-08]
    paths: ["apps/host/src/launcher/**", "apps/host/fixtures/launcher/**", "crates/hn-jail/**", "CONSTRAINTS.md"]
    acceptance:
      - "The launcher starts mcp-stdio children, with $SELF from a directory it owns; a kind whose limits cannot be enforced is refused (C-07, C-08)"
      - "A manifest can only narrow its profile, never widen it; a test covers each grant a manifest can set (C-08)"
      - "Manifest limits (mem_mb, pids, cpu_s, call_timeout_s) are enforced outside the child; cpu_s and call_timeout_s count per call (C-08)"
      - "The child's stdio is pipes, not sockets, and stderr is never logged as it is (C-09, C-26)"
      - "How a stdio server's own HTTP reaches the gateway, limited to its manifest hosts, is split off: WS03-P5 (C-03, WS03-P1-05 review)"
    gate: P1-GATE-02
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS03-P2-01
    title: "Cloud model providers and spending limits"
    phase: P2
    depends_on: []
    paths: ["apps/host/src/egress/**", "apps/host/src/cli/node.ts", "apps/host/src/store/migrations.ts", "apps/host/config/**", "packages/spec-schema/**", "specs/**", "crates/hn-specs/**"]
    acceptance:
      - "hostd builds its providers from configuration that holds a vault reference, never a key; only the gateway adds the key (C-03, C-21)"
      - "A provider address must be https and must match what the user set; agentd cannot name or change it"
      - "Spending of all runs is added up across restarts for each 8-hour window and each week (ADR-0047), and a paid call beyond maxBudget or maxWeeklyBudget is refused with a typed code; the local tier still works"
      - "A local_only run reaches no provider, also with a provider set up (C-04)"
      - "Tests use a stand-in server; no test and no CI job needs a real key"
    gate: P2-GATE-05
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS03-P2-02
    title: "Windows jail trial"
    phase: P2
    depends_on: [WS03-P1-01]
    paths: ["spike/**", "docs/adr/**", "docs/plan/**", "docs/architecture/07-sandbox-and-egress.md"]
    acceptance:
      - "Two working days at most, on a branch that is never merged: a sandbox user, a restricted token, a job object and WFP rules around a probe child"
      - "The boundary tests that Linux has run on a Windows runner, each with green or red: database, key store, another child's socket, network, limits, and a missing primitive (C-07)"
      - "ADR-0052 answers OQ-08 with that table and proposes to keep Windows in v1 or to apply scope valve 2. The maintainer decides"
      - "Only the documents are merged. hn-jail on Windows still refuses to start a child (C-07)"
      - "When the answer is to keep Windows, the cards for the real backend are written in the same PR"
    gate: P2-GATE-04
    size: M
    security: false
  - id: WS03-P4-01
    title: "Taint across subagents, and the /llm backstop"
    phase: P4
    depends_on: [WS04-P4-03]
    paths: ["apps/host/src/harness/**", "apps/host/src/egress/**", "docs/security/threat-model.md"]
    acceptance:
      - "What a subagent has seen counts for its parent when the result comes back, on the normal way, after a failure, a cancel and a resume (C-04)"
      - "A subagent of a run on the local tier stays on that tier, also after a resume (ADR-0045)"
      - "The /llm proxy refuses a request of a run whose taint is above the provider's class, even when context assembly has let a record through (test that plants a canary)"
      - "A property test over random trees of runs finds no way for a local_only canary to reach a cloud provider"
    gate: P4-GATE-03
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS03-P2-03
    title: "Windows backend: a child in an AppContainer and a job object"
    phase: P2
    depends_on: [WS03-P2-02]
    paths: ["crates/hn-jail/**"]
    acceptance:
      - "Each child gets an AppContainer of its own without capabilities, in a job object, and inherits only the handles named for it; the four profiles apply, and one that cannot be expressed stops the child (C-07, C-08)"
      - "Access entries exist only for the child's own files and are removed when it ends"
      - "One C-07 refusal test each: the AppContainer, its access entries, the job object or one of its limits cannot be made. hn-jail checks from outside that the started child is in both"
      - "unsafe stays in src/sys.rs (C-25); jail job green on the Windows runner"
      - "The compiled agentd starts in it and answers over the handles that it inherits (test on the Windows runner). hostd does not launch it yet: that is WS03-P2-04"
    gate: P2-GATE-04
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS03-P2-04
    title: "Launcher and agentd on Windows"
    phase: P2
    depends_on: [WS03-P2-05]
    paths: ["apps/host/src/launcher/**", "apps/agentd/src/**", ".github/workflows/ci.yml"]
    acceptance:
      - "The launcher starts agentd and stdio MCP servers through hn-jail on Windows, each over its own unnamed channel (C-06, C-09)"
      - "Limits, call limits, clean-up after a crash, a manifest's narrower grants and a server's secrets work as on Linux, or the launch is refused (C-07, C-08, C-21)"
      - "A run of hn ask with a stand-in model passes on Windows with agentd in the jail"
    gate: P2-GATE-04
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS03-P2-05
    title: "Windows backend: ways out, and clean-up after a crash"
    phase: P2
    depends_on: [WS03-P2-03]
    paths: ["crates/hn-jail/**"]
    acceptance:
      - "The probes of the trial are tests: files, key store, hostd's pipe and memory, another child's handles and files, TCP and UDP also from a thread with another token, DNS, ping, file shares"
      - "Three ways out that the trial left open are tested against a control that works: a process started through WMI, one through the task scheduler, and a connection to a port that the child opens. A way out that cannot be closed stops the lane and goes to the maintainer"
      - "After a crash of hostd no child runs on, and the next start removes the access entries and AppContainers that are left"
    gate: P2-GATE-04
    size: M
    security: true
    labels: ["risk:security"]
  - id: WS03-P2-07
    title: "Windows: runs that are up together share their marks"
    phase: P2
    depends_on: [WS03-P2-04]
    paths: ["apps/host/src/harness/dispatch/**", "apps/host/src/launcher/**", "docs/security/threat-model.md"]
    acceptance:
      - "On Windows, when a run gets a more private mark or is marked as untrusted, every other run whose child is up gets it too, stored before the data goes to the child. A run that starts beside a marked one begins with its marks (C-04, C-19)"
      - "A child outside a run, such as a stdio MCP server, counts as beside every run that it is up with"
      - "A test with two runs: one reads local_only data, and the gateway refuses the next cloud model call of the other. On Linux, where children are kept apart, nothing changes"
      - "While hostd deletes the directories of a child, another child that still runs cannot lead it to other files, by putting a link in place of a directory"
      - "The threat model says that two hostile children on Windows can share files and memory, and what hostd does about it"
    gate: P2-GATE-04
    size: S
    security: true
    labels: ["risk:security"]
  - id: WS03-P2-06
    title: "Boundary suite on Windows"
    phase: P2
    depends_on: [WS03-P2-07]
    paths: ["apps/host/src/launcher/**", ".github/workflows/ci.yml", ".github/workflows/nightly.yml", "docs/architecture/**", "docs/security/threat-model.md", "docs/plan/**"]
    acceptance:
      - "The boundary suite (`apps/host/src/launcher/boundary.bun.test.ts`) passes on Windows with the real children, on PRs and nightly. Its result is recorded for P2-GATE-04; red applies scope valve 2"
      - "The docs that still name a sandbox user on Windows say AppContainer: 01-trust-zones, 13-deployment and the threat model"
    gate: P2-GATE-04
    size: S
    security: true
    labels: ["risk:security"]
  - id: WS03-P2-08
    title: "Windows: the solver counts for the agents beside it from its start"
    phase: P2
    depends_on: [WS03-P2-07]
    paths: ["apps/host/src/launcher/**", "apps/host/src/harness/solver/**", "apps/host/src/harness/dispatch/**", "docs/security/threat-model.md"]
    acceptance:
      - "On Windows two children that are up can share what they know. What hostd sends to engined counts for every run whose child is up before engined gets it, not only after it has answered (C-04)"
      - "A test: while engined works on `local_only` records, the next cloud call of another run is refused"
      - "Linux is unchanged"
    gate: P2-GATE-04
    size: S
    security: true
    labels: ["risk:security"]
  - id: WS03-P5-01
    title: "Names are replaced before data goes to a cloud model"
    phase: P5
    depends_on: [WS06-P5-02]
    paths: ["docs/adr/**", "apps/host/src/egress/**", "apps/host/src/harness/**", "apps/host/src/store/**", "apps/host/src/cli/**", "packages/harness-core/**", "packages/testkit/**", "tools/egress-audit/**", "docs/design/privacy.md", "CONSTRAINTS.md"]
    acceptance:
      - "Must be done before anyone but the maintainer uses a connector"
      - "ADR-0061 first. It says what is replaced (people, places, employer, addresses, phone numbers), where in hostd, how the real names come back into an answer and into the arguments of a tool, and what is not found in free text. It compares at least names that the node knows, and a local model that finds them. It stays Proposed until the maintainer accepts it"
      - "A name from a known field is never sent to a cloud model, also when it comes up again in free text (property test with canaries)"
      - "The same name has the same stand-in within a conversation, and a stand-in tells nothing about the name"
      - "The approval and the answer that the user sees have the real names. An approval covers the real arguments (C-13)"
      - "privacy.md says what is replaced and what can be missed"
      - "When the ADR shows that this is more than one card, it is split before the building starts"
    gate: P5-GATE-03
    size: M
    security: true
    labels: ["risk:security"]
---

# WS03 Sandbox & egress

**Mission:** nothing untrusted touches secrets or the network directly. Every child runs in `hn-jail`, fails closed, and reaches the world only through the host's egress gateway.

## Owns

`crates/hn-jail`, the host `launcher/` and `egress/` modules, `tools/egress-audit`, the host dependency allowlist, the boundary rules, the sensitive-path list, [CONSTRAINTS.md](../../CONSTRAINTS.md), [SECURITY.md](../../SECURITY.md) and `docs/security/`.

## Depends on

WS01 (profile and IPC schemas), WS02 (log, vault, dispatch).

## Merge gate for WS04 and WS06

After P1 exits, no agentd or connector work merges unjailed in CI. A PR touching `apps/agentd/**`, `packages/harness-core/**` or `apps/host/src/mcp/**` must pass the `jail` job and carry a `sandbox-reviewer` pass. `HN_DEV_UNJAILED` is a local developer switch only and is refused when `CI=true` (`P1-GATE-05`).

## Deliverables by phase

| Deliverable | Content                                                                                                                                                                                 | Acceptance                                             |
| ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| WS03-P0     | P0-SPK-c; boundary rules live with failing fixtures                                                                                                                                     | `P0-GATE-01`, `P0-GATE-05`                             |
| WS03-P1     | Profiles as data, Linux backend, launcher with per-child sockets, egress gateway and audit log, per-run taint, boundary suite                                                           | `P1-GATE-02`, `P1-GATE-04`, `P1-GATE-05`               |
| WS03-P2     | Cloud model providers and spending limits for a window and a week; macOS backend (`WS03-P1-03`, moved from P1); Windows backend with an AppContainer (ADR-0052); boundary tests on both | `P2-GATE-06`; `P2-GATE-04` (red applies scope valve 2) |
| WS03-P4     | Taint carried across subagent runs; `/llm` proxy backstop test                                                                                                                          | `P4-GATE-03`                                           |
| WS03-P5     | stdio MCP servers under hn-jail; an ADR and code for how a server's own HTTP reaches the gateway over its one socket, limited to its manifest hosts; egress audit with canary corpus    | `P5-GATE-03`                                           |
| WS03-P6     | Release egress audit                                                                                                                                                                    | `P6-GATE-01`                                           |
| WS03-P7     | Sibling sandboxes for `run_skill_script`: no network, no sockets (C-08)                                                                                                                 | `P7-GATE-05`                                           |

## Constraints touched

C-03, C-04, C-05, C-06, C-07, C-08, C-09, C-24, C-25. Never-cut list in [roadmap.md](../plan/roadmap.md#never-cut).

## ADRs

ADR-0004, ADR-0017, ADR-0018, ADR-0019, ADR-0031, ADR-0052.

## Done when

The release egress audit passes, boundary tests are green on every shipped OS, and no OS ships without a working hn-jail backend.

## Risks

R3 (owner). Watch list: Ubuntu AppArmor user-namespace restriction, macOS `sandbox-exec` deprecation, dependency-cruiser and `bun:` modules.
