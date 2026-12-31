// @ts-check
// dependency-cruiser config for Home Node: trust-zone import boundaries.
//
// SENSITIVE PATH (.github/sensitive-paths.txt). Every rule name is `C-NN-<slug>` and maps to an entry
// in CONSTRAINTS.md. `repo-guard constraints` fails if CONSTRAINTS.md cites a rule name that is not
// in this file, so renaming or deleting a rule means changing CONSTRAINTS.md too, and that needs an ADR.
// Run: `pnpm boundaries` (CI job `ts`). Zones and allowed @hn deps follow the package table in
// docs/architecture/12-repo-and-boundaries.md.
//
// Assumptions this file relies on (verify in P0):
// - preserveSymlinks stays false, so `@hn/x` resolves to the real path `packages/x/src/index.ts` and
//   npm packages resolve to `node_modules/.pnpm/<pkg>@<v>/node_modules/<pkg>/...`. The npm regexes
//   below match the `node_modules/<pkg>/` substring, so they hold for both hoisted and pnpm layouts.
// - Bun built-ins are registered as core modules (builtInModules.add). If dependency-cruiser does not
//   treat them as core, C-01 and C-24-shared-no-platform still match them by name.
// - Type-only imports are ignored (tsPreCompilationDeps: false): these rules govern runtime code.

"use strict";

const fs = require("node:fs");
const path = require("node:path");

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

/** Escape a string for use inside a RegExp source. */
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Never matches a real module path (paths are never empty). */
const MATCH_NOTHING = "^$";

/** A workspace package root: `apps/x/`, `packages/x/`, `tools/x/`, `packs/x/`, `evals/`, `e2e/`, `specs/`. */
const PACKAGE_ROOT = "^(?:(?:apps|packages|tools|packs)/[^/]+|evals|e2e|specs)/";

/**
 * Test and tool-config files: allowed to import test runners and @hn/config presets, and exempt from
 * the product-code rules that cite this pattern (C-05, C-06, C-18, C-24, C-30). Only real test
 * locations: `*.test.*` / `*.spec.*` files, `__tests__/` dirs, and the package-root `test/` and
 * `fixtures/` dirs and `*.config.*` files. A `src/fixtures/`, `src/test/` or `src/x.config.ts` is
 * product code and gets no exemption. Test-named files and `__tests__/` are exempt at any depth, so
 * a non-test helper placed there is caught by review, not by this file.
 */
const TEST_OR_CONFIG_FILE =
  "(?:\\.(?:test|spec)\\.[cm]?[jt]sx?$|/__tests__/" +
  `|${PACKAGE_ROOT}(?:test|fixtures)/` +
  `|${PACKAGE_ROOT}[^/]+\\.config\\.[cm]?[jt]s$)`;

/** C-05: npm packages the host may import, read from apps/host/deps.allowlist.json. Fails closed. */
function hostNpmAllowedPattern() {
  const file = path.join(__dirname, "apps", "host", "deps.allowlist.json");
  let names;
  try {
    const json = JSON.parse(fs.readFileSync(file, "utf8"));
    names = Object.keys(json.deps ?? {});
  } catch (error) {
    // Fail closed: without the allowlist the C-05 rule cannot be built, so the cruise must not pass.
    throw new Error(`C-05: cannot read host dependency allowlist ${file}: ${String(error)}`);
  }
  if (names.length === 0) return MATCH_NOTHING;
  return `node_modules/(?:${names.map(escapeRe).join("|")})/`;
}

// ---------------------------------------------------------------------------------------------
// Zones (package table, docs/architecture/12-repo-and-boundaries.md)
// ---------------------------------------------------------------------------------------------

const HOST = "^apps/host/";
const RUNTIME = "^(?:apps/agentd|packages/(?:harness-core|llm|pack-format))/";
const SHARED = "^packages/(?:spec-schema|validate|protocol|spec-runtime|log)/";
const CLIENT =
  "^(?:apps/(?:client|desktop)|packages/(?:spec-renderer|ui-catalog|tokens|widgets|client-store|capabilities))/";
const EDGE = "^apps/relay/";
const PRODUCT_CODE = "^(?:apps|packages)/";
const DEV_ZONE = "^(?:packages/(?:testkit|config)|tools/[^/]+|evals|e2e)/";
const WORKSPACE = "^(?:apps|packages|packs|specs|tools|evals|e2e)/";

// Network modules (C-03). The one listener for programs of the user, a UDS or a named pipe, is in
// apps/host/src/transport/socket.ts.
const NET_MODULES =
  "^(?:node:)?(?:net|http|https|http2|tls|dgram|dns|dns/promises)$" +
  "|node_modules/(?:undici|ws|axios|node-fetch|got|ky|isomorphic-ws)/";

// Process-spawning modules (C-06). `Bun.spawn` is a global: Biome noRestrictedGlobals covers it.
const SPAWN_MODULES =
  "^(?:node:)?(?:child_process|cluster)$|node_modules/(?:execa|cross-spawn|node-pty|shelljs|zx)/";

// Ways to open a database (C-01). The host's binding is bun:ffi (ADR-0033); `node:sqlite` is built into Node and Bun.
const SQLITE_MODULES =
  "^(?:bun:(?:sqlite|ffi)|(?:node:)?sqlite)$" +
  "|node_modules/(?:better-sqlite3|better-sqlite3-multiple-ciphers|@journeyapps/sqlcipher|sqlite-vec)/";

// Database and keychain access (C-01). The host's keychain binding is the global `Bun.secrets` (ADR-0037), which
// dependency-cruiser cannot see; the keychain packages here are listed so that nobody adds one.
const STORE_AND_VAULT_MODULES = `${SQLITE_MODULES}|node_modules/(?:keytar|@napi-rs/keyring)/|^apps/host/src/(?:store|vault)/`;

// Agent SDKs and the runtime zone (C-05). Never in the host.
const AGENT_SDKS =
  "^packages/(?:harness-core|llm|pack-format)/" +
  "|node_modules/(?:@openai/agents[^/]*|ai|@ai-sdk/[^/]+|@hn/(?:harness-core|llm|pack-format))/";

// MCP client transports (C-02). agentd may use the SDK Client over its host socket, never a
// stdio/HTTP/SSE/WebSocket transport. Only apps/host/src/mcp/client talks to MCP servers.
const MCP_CLIENT_TRANSPORTS =
  "node_modules/@modelcontextprotocol/sdk/.*client/(?:stdio|sse|streamableHttp|websocket)\\.[cm]?js$";

// Telemetry and trace exporters (C-20).
const TELEMETRY_EXPORTERS =
  "node_modules/(?:@opentelemetry/exporter-[^/]+|@sentry/[^/]+|posthog-node|posthog-js|@datadog/[^/]+|newrelic|@honeycombio/[^/]+)/";

// Parsers for untrusted pack and skill files (C-30). If the host ever needs one of these for
// trusted input, an ADR amends C-30 and this list.
const UNTRUSTED_PACK_PARSERS =
  "^packages/pack-format/|^packs/|^specs/fixtures/packs/" +
  "|node_modules/(?:gray-matter|front-matter|js-yaml|yaml|remark-parse|remark-frontmatter|unified|micromark|markdown-it|marked|jszip|adm-zip|unzipper|tar|tar-stream)/";

// UI frameworks (C-24): shared code is imported by both the host and the clients.
const UI_FRAMEWORKS =
  "node_modules/(?:react|react-dom|react-native|expo|expo-[^/]+|@expo/[^/]+|@react-native/[^/]+)/";

// ---------------------------------------------------------------------------------------------
// C-24: allowed @hn dependencies per package (package table). One generated rule per package,
// named `C-24-allowed-deps-<dir>`. Every package may also import @hn/testkit and @hn/config here;
// C-24-testkit-dev-only and C-24-config-presets-only narrow those to test and config files.
// ---------------------------------------------------------------------------------------------

const DIR = {
  "spec-schema": "packages/spec-schema",
  validate: "packages/validate",
  protocol: "packages/protocol",
  "spec-runtime": "packages/spec-runtime",
  log: "packages/log",
  "harness-core": "packages/harness-core",
  llm: "packages/llm",
  "pack-format": "packages/pack-format",
  "spec-renderer": "packages/spec-renderer",
  "ui-catalog": "packages/ui-catalog",
  tokens: "packages/tokens",
  widgets: "packages/widgets",
  "client-store": "packages/client-store",
  capabilities: "packages/capabilities",
  testkit: "packages/testkit",
  config: "packages/config",
  specs: "specs",
  "pack-core": "packs/core",
};

/** @type {Record<string, string[]>} source dir -> allowed @hn deps (by short name) */
const ALLOWED_HN_DEPS = {
  "apps/host": ["spec-schema", "validate", "protocol", "spec-runtime", "specs", "log"],
  "apps/agentd": ["harness-core", "llm", "pack-format", "validate", "spec-schema", "log"],
  "apps/client": [
    "spec-renderer",
    "ui-catalog",
    "tokens",
    "widgets",
    "client-store",
    "capabilities",
    "protocol",
    "spec-runtime",
    "validate",
    "spec-schema",
  ],
  "apps/desktop": [],
  "apps/relay": ["protocol", "spec-schema"],
  "packs/core": [],
  specs: [],
  "packages/spec-schema": [],
  "packages/validate": ["spec-schema"],
  "packages/protocol": ["spec-schema"],
  "packages/spec-runtime": ["spec-schema"],
  "packages/log": [],
  "packages/harness-core": ["spec-schema", "validate", "llm", "log"],
  "packages/llm": ["spec-schema", "log"],
  "packages/pack-format": ["spec-schema"],
  "packages/spec-renderer": ["spec-schema", "spec-runtime", "ui-catalog"],
  "packages/ui-catalog": ["spec-schema", "tokens"],
  "packages/tokens": [],
  "packages/widgets": ["spec-schema", "tokens"],
  "packages/client-store": ["spec-schema", "spec-runtime", "protocol"],
  "packages/capabilities": ["spec-schema"],
  "packages/testkit": ["spec-schema", "validate", "protocol", "llm", "specs"],
  "packages/config": [],
  "tools/repo-guard": [],
  "tools/codegen": ["spec-schema", "specs", "pack-format", "pack-core", "spec-runtime", "validate"],
  "tools/spec-lint": ["specs"],
  "tools/schema-compat": ["specs"],
  "tools/egress-audit": ["spec-schema"],
  "tools/gh-bootstrap": [],
  evals: ["harness-core", "llm", "testkit", "validate", "specs"],
  e2e: ["testkit"],
};

/** @returns {import('dependency-cruiser').IForbiddenRuleType[]} */
function allowedDepsRules() {
  return Object.entries(ALLOWED_HN_DEPS).map(([dir, deps]) => {
    const allowedDirs = [dir, ...deps.map((d) => DIR[d]), DIR.testkit, DIR.config];
    for (const d of allowedDirs) {
      if (!d) throw new Error(`C-24: unknown package short name in ALLOWED_HN_DEPS for ${dir}`);
    }
    const unique = [...new Set(allowedDirs)];
    return {
      name: `C-24-allowed-deps-${dir.replace(/\//g, "-")}`,
      comment: `C-24: ${dir} may import only its allowed @hn deps (${deps.join(", ") || "none"}). See CONSTRAINTS.md#c-24.`,
      severity: "error",
      from: { path: `^${escapeRe(dir)}/` },
      to: {
        path: WORKSPACE,
        pathNot: `^(?:${unique.map(escapeRe).join("|")})/`,
      },
    };
  });
}

// ---------------------------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------------------------

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    // C-01 ----------------------------------------------------------------------------------------
    {
      name: "C-01-runtime-no-store-or-vault",
      comment:
        "C-01: agentd and the runtime packages hold no DB handle and no keychain access. Data reaches them only as tool results over the host socket. See CONSTRAINTS.md#c-01.",
      severity: "error",
      from: { path: RUNTIME },
      to: { path: STORE_AND_VAULT_MODULES },
    },
    {
      name: "C-01-host-sqlite-only-in-store",
      comment:
        "C-01: inside the host, only apps/host/src/store opens the database. Other modules call the store (ADR-0033). See CONSTRAINTS.md#c-01.",
      severity: "error",
      from: { path: "^apps/host/", pathNot: "^apps/host/src/store/" },
      to: { path: SQLITE_MODULES },
    },

    // C-02 ----------------------------------------------------------------------------------------
    {
      name: "C-02-mcp-transports-only-in-host-client",
      comment:
        "C-02: hostd is the only MCP client of user-registered servers. MCP client transports are imported only in apps/host/src/mcp/client. agentd talks MCP only to the host node server over its own socket. See CONSTRAINTS.md#c-02.",
      severity: "error",
      from: { path: PRODUCT_CODE, pathNot: "^(?:apps/host/src/mcp/client/|packages/testkit/)" },
      to: { path: MCP_CLIENT_TRANSPORTS },
    },

    // C-03 ----------------------------------------------------------------------------------------
    {
      name: "C-03-net-only-in-egress",
      comment:
        "C-03: in the host, network modules are imported only in apps/host/src/egress (the gateway), and in apps/host/src/transport/socket.ts, which opens the local endpoint by its path (ADR-0046). Other modules call the gateway. See CONSTRAINTS.md#c-03.",
      severity: "error",
      from: {
        path: "^apps/host/src/",
        pathNot: "^apps/host/src/(?:egress/|transport/socket\\.ts$)",
      },
      to: { path: NET_MODULES },
    },
    {
      name: "C-03-runtime-net-only-in-transport",
      comment:
        "C-03: the runtime zone reaches the world only through its host socket (apps/agentd/src/host-socket). @hn/llm gets its fetch from there. See CONSTRAINTS.md#c-03.",
      severity: "error",
      from: { path: RUNTIME, pathNot: "^apps/agentd/src/host-socket/" },
      to: { path: NET_MODULES },
    },
    {
      name: "C-03-egress-entry-only",
      comment:
        "C-03: other host modules import only the entry of apps/host/src/egress. Its dialer sends without the audit log. See CONSTRAINTS.md#c-03.",
      severity: "error",
      from: { path: "^apps/host/", pathNot: "^apps/host/src/egress/" },
      to: { path: "^apps/host/src/egress/", pathNot: "^apps/host/src/egress/index\\.ts$" },
    },

    // C-24 (resolution) ---------------------------------------------------------------------------
    {
      name: "C-24-no-unresolvable",
      comment:
        "C-24: every import must resolve. An undeclared workspace or npm dependency does not resolve, which would otherwise hide boundary violations (e.g. apps/host importing @hn/harness-core). Declare the dependency, or don't import it. See CONSTRAINTS.md#c-24.",
      severity: "error",
      from: {},
      to: { couldNotResolve: true },
    },

    // C-05 ----------------------------------------------------------------------------------------
    {
      name: "C-05-host-no-agent-sdk",
      comment:
        "C-05: the host never imports an agent SDK, @hn/harness-core, @hn/llm or @hn/pack-format. The harness runtime lives in agentd. See CONSTRAINTS.md#c-05.",
      severity: "error",
      from: { path: HOST },
      to: { path: AGENT_SDKS },
    },
    {
      name: "C-05-host-deps-allowlist",
      comment:
        "C-05: host production code imports npm packages only from apps/host/deps.allowlist.json. Adding one needs an ADR reference in the allowlist entry. Lockfile-transitive closure is checked by `repo-guard host-deps`. See CONSTRAINTS.md#c-05.",
      severity: "error",
      from: { path: HOST, pathNot: TEST_OR_CONFIG_FILE },
      to: { path: "node_modules/", pathNot: hostNpmAllowedPattern() },
    },

    // C-06 ----------------------------------------------------------------------------------------
    {
      name: "C-06-spawn-only-in-launcher",
      comment:
        "C-06: child processes are spawned only by apps/host/src/launcher, through hn-jail. See CONSTRAINTS.md#c-06.",
      severity: "error",
      from: {
        path: PRODUCT_CODE,
        pathNot: `^(?:apps/host/src/launcher/|packages/(?:testkit|config)/)|${TEST_OR_CONFIG_FILE}`,
      },
      to: { path: SPAWN_MODULES },
    },

    // C-15 ----------------------------------------------------------------------------------------
    {
      name: "C-15-client-no-webview",
      comment:
        "C-15: no WebView for pack UI. Surfaces are signed data rendered by compiled components. See CONSTRAINTS.md#c-15.",
      severity: "error",
      from: { path: CLIENT },
      to: { path: "node_modules/react-native-webview/" },
    },

    // C-18 ----------------------------------------------------------------------------------------
    {
      name: "C-18-spec-schema-only-zod",
      comment:
        "C-18: packages/spec-schema imports only zod (and its own files). It is the root of the contract graph. See CONSTRAINTS.md#c-18.",
      severity: "error",
      from: { path: "^packages/spec-schema/", pathNot: TEST_OR_CONFIG_FILE },
      to: {
        path: `node_modules/|${WORKSPACE}`,
        pathNot: "^packages/spec-schema/|node_modules/zod/",
      },
    },

    // C-20 ----------------------------------------------------------------------------------------
    {
      name: "C-20-no-telemetry-exporters",
      comment:
        "C-20: no trace or telemetry export from the node. Traces stay in the host store. Crash reporting (P6) needs a scrubber review and an ADR. See CONSTRAINTS.md#c-20.",
      severity: "error",
      from: { path: `${HOST}|${RUNTIME}|^packages/log/` },
      to: { path: TELEMETRY_EXPORTERS },
    },

    // C-23 ----------------------------------------------------------------------------------------
    {
      name: "C-23-relay-envelope-only",
      comment:
        "C-23: the relay is blind. apps/relay imports only @hn/protocol envelope types and @hn/spec-schema, never session or bundle logic from elsewhere. See CONSTRAINTS.md#c-23.",
      severity: "error",
      from: { path: EDGE },
      to: {
        path: WORKSPACE,
        pathNot: "^(?:apps/relay|packages/protocol|packages/spec-schema)/",
      },
    },

    // C-24 ----------------------------------------------------------------------------------------
    {
      name: "C-24-shared-no-platform",
      comment:
        "C-24: shared packages run in the host, agentd and every client. No node:, bun: or other runtime built-ins. See CONSTRAINTS.md#c-24.",
      severity: "error",
      from: { path: SHARED },
      to: { dependencyTypes: ["core"] },
    },
    {
      name: "C-24-shared-no-ui-framework",
      comment:
        "C-24: shared packages never import React, React Native or Expo (the host imports them). See CONSTRAINTS.md#c-24.",
      severity: "error",
      from: { path: SHARED },
      to: { path: UI_FRAMEWORKS },
    },
    {
      name: "C-24-no-app-to-app",
      comment:
        "C-24: an app never imports another app. Share code through packages/. See CONSTRAINTS.md#c-24.",
      severity: "error",
      from: { path: "^apps/([^/]+)/" },
      to: { path: "^apps/", pathNot: "^apps/$1/" },
    },
    {
      name: "C-24-packages-no-apps",
      comment: "C-24: packages never import apps. See CONSTRAINTS.md#c-24.",
      severity: "error",
      from: { path: "^packages/" },
      to: { path: "^apps/" },
    },
    {
      name: "C-24-public-entry-only",
      comment:
        "C-24: import another package only through its public entry (src/index.ts). Deep imports bypass the reviewed API. See CONSTRAINTS.md#c-24.",
      severity: "error",
      from: { path: "^((?:apps|packages|tools|packs)/[^/]+|evals|e2e|specs)/" },
      to: {
        path: "^packages/[^/]+/",
        pathNot: "^$1/|^packages/[^/]+/src/index\\.tsx?$|^packages/config/",
      },
    },
    {
      name: "C-24-client-no-runtime-or-host",
      comment:
        "C-24: the client zone never imports the host, agentd, the runtime packages or testkit. See CONSTRAINTS.md#c-24.",
      severity: "error",
      from: { path: CLIENT, pathNot: TEST_OR_CONFIG_FILE },
      to: {
        path: "^(?:apps/(?:host|agentd)|packages/(?:harness-core|llm|pack-format|testkit))/",
      },
    },
    {
      name: "C-24-testkit-dev-only",
      comment:
        "C-24: @hn/testkit is imported only by tests, evals, e2e and tools. See CONSTRAINTS.md#c-24.",
      severity: "error",
      from: { path: PRODUCT_CODE, pathNot: `${DEV_ZONE}|${TEST_OR_CONFIG_FILE}` },
      to: { path: "^packages/testkit/" },
    },
    {
      name: "C-24-config-presets-only",
      comment:
        "C-24: @hn/config holds presets and is imported only by tool config files. See CONSTRAINTS.md#c-24.",
      severity: "error",
      from: { path: WORKSPACE, pathNot: `^packages/config/|${TEST_OR_CONFIG_FILE}` },
      to: { path: "^packages/config/" },
    },
    ...allowedDepsRules(),

    // C-30 ----------------------------------------------------------------------------------------
    {
      name: "C-30-host-no-untrusted-parsers",
      comment:
        "C-30: the host never parses untrusted pack or skill files in-process. Imports run jailed (agentd import worker) and arrive as JSON validated by @hn/validate. See CONSTRAINTS.md#c-30.",
      severity: "error",
      from: { path: HOST, pathNot: TEST_OR_CONFIG_FILE },
      to: { path: UNTRUSTED_PACK_PARSERS },
    },

    // Hygiene -------------------------------------------------------------------------------------
    {
      name: "no-circular",
      comment: "Circular dependencies make boundary rules and replay order unreliable.",
      severity: "error",
      from: {},
      to: { circular: true },
    },
  ],

  options: {
    // npm packages appear in the graph (so rules can name them) but are not crawled.
    doNotFollow: { path: "node_modules" },

    // Workspace dirs, plus npm and core modules so that rules forbidding them can fire.
    // (A bare `^(apps|packages|...)/` includeOnly would drop node_modules and core modules from the
    // graph and silently disable C-01, C-03, C-05, C-06, C-18, C-20, C-24-shared-no-platform, C-30.)
    includeOnly: {
      path: "^(?:apps|packages|tools|evals|e2e|packs|specs)/|node_modules/|^(?:node:|bun(?::|$))|^(?:@[a-z0-9._-]+/)?[a-z0-9._-]+(?:/[^/]+)*$",
    },

    exclude: {
      // tools/repo-guard/fixtures: deliberate violations, cruised from a temp copy by boundary-fixtures.test.ts.
      path: "(?:^|/)(?:\\.turbo|\\.expo|\\.wrangler|coverage|target|stub-dist)/|^apps/desktop/src-tauri/|^tools/repo-guard/fixtures/",
    },

    moduleSystems: ["es6", "cjs"],
    tsPreCompilationDeps: false,
    preserveSymlinks: false,
    skipAnalysisNotInRules: true,

    tsConfig: { fileName: "tsconfig.json" },

    // Packages export TS source (`"exports": { ".": "./src/index.ts" }`), no build step.
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "require", "node", "default", "types"],
      mainFields: ["module", "main", "types", "typings"],
      extensions: [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".json"],
    },

    builtInModules: {
      add: ["bun", "bun:sqlite", "bun:ffi", "bun:test", "bun:jsc"],
    },

    reporterOptions: {
      text: { highlightFocused: true },
    },
  },
};
