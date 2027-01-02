import { listFixtures, readFixtureJson } from "@hn/testkit";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  AGENT_TO_HOST_METHODS,
  CallHash,
  CapabilityManifest,
  DATA_CLASS_KEY,
  HOST_TO_AGENT_METHODS,
  IpcAgentEvent,
  IpcAgentRequest,
  IpcCassette,
  IpcError,
  IpcHostEvent,
  IpcHostRequest,
  IpcResponse,
  ModelTier,
  REFINEMENTS,
  RiskClass,
  RunHandle,
  specs,
  TOOL_ID,
  TOOL_NAME_GRAMMAR,
} from "./index";

// WS01-P0-04: IPC kernel API envelopes (C-09, C-10, C-13, C-29) and the capability manifest (C-14, C-16, C-21).
// Expected shape written out from docs/architecture/04 and 08 and the WS01-P0-04 review delta. Module-level
// code uses only these literals, so a missing export fails each test rather than the whole file.

/** Kernel message specs by direction, with the methods each carries (C-09: the direction is the socket's). */
const KERNEL: Record<string, { from: "host" | "agent"; methods: string[] }> = {
  "ipc-host-request": { from: "host", methods: ["run.start", "run.resume", "run.cancel"] },
  "ipc-host-event": { from: "host", methods: ["run.expired", "model.chunk"] },
  "ipc-agent-request": {
    from: "agent",
    methods: ["tool.call", "model.call", "run.pause", "run.finish"],
  },
  "ipc-agent-event": { from: "agent", methods: ["run.usage", "model.cancel"] },
};

const KERNEL_IDS = Object.keys(KERNEL);
const HOST_IDS = KERNEL_IDS.filter((id) => KERNEL[id]?.from === "host");
const AGENT_IDS = KERNEL_IDS.filter((id) => KERNEL[id]?.from === "agent");

const HOST_METHODS = ["run.start", "run.resume", "run.cancel", "run.expired", "model.chunk"];
/** The required params that run.start and run.resume share, besides the handle. */
const RUN_FIELDS = [
  "run_id",
  "agent",
  "instructions",
  "job",
  "tier",
  "max_turns",
  "tools",
  "routing",
];
/** The optional params that run.start and run.resume share. */
const OPTIONAL_RUN_FIELDS = [
  "harness",
  "home",
  "notes",
  "agents",
  "started",
  "earlier",
  "output_schema",
  "compaction",
  "parent_run_id",
];
const AGENT_METHODS = [
  "tool.call",
  "model.call",
  "run.pause",
  "run.finish",
  "run.usage",
  "model.cancel",
];

const IPC_IDS = [
  "run-handle",
  "risk-class",
  ...KERNEL_IDS,
  "ipc-response",
  "ipc-error",
  "ipc-cassette",
  "capability-manifest",
] as const;

/** Specs whose documents are JSON objects (the rest are scalar specs). */
const OBJECT_IDS = [
  ...KERNEL_IDS,
  "ipc-response",
  "ipc-error",
  "ipc-cassette",
  "capability-manifest",
];

/** Latest fixture version per spec; unlisted specs are v0. */
const LATEST: Record<string, number> = {
  "ipc-host-request": 2,
  "ipc-agent-request": 1,
  "ipc-response": 1,
  "ipc-cassette": 1,
  "capability-manifest": 1,
};
const dirOf = (id: string): string => `${id}/v${LATEST[id] ?? 0}`;

const ENVELOPE_IDS = [...KERNEL_IDS, "ipc-response", "ipc-error"];

const RESULT_STATUSES = ["ack", "ok", "interrupted", "failed", "denied", "answered"];

/** Property-name tokens that would carry a caller identity; identity is the socket (C-09). */
const IDENTITY_TOKENS = new Set(["caller", "pid", "uid", "peer", "process"]);

const MANIFEST_RULES = ["c04-answer-class", "manifest-approved-tools"];
const REFINE_KEY = "x-hn-refine";

const HASH = `sha256:${"0123456789abcdef".repeat(4)}`;

// --- JSON Schema helpers ------------------------------------------------------------------------

type JsonObject = Record<string, unknown>;

const isObject = (v: unknown): v is JsonObject =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function jsonSchema(schema: z.ZodType): JsonObject {
  return z.toJSONSchema(schema, { target: "draft-2020-12" }) as JsonObject;
}

function spec(id: string): z.ZodType {
  const schema = specs[id];
  if (!schema) throw new Error(`specs has no ${JSON.stringify(id)}`);
  return schema;
}

const at = (s: unknown, ...path: string[]): unknown =>
  path.reduce<unknown>((cur, k) => (isObject(cur) ? cur[k] : undefined), s);

/** A schema without its data class and `$schema`, to compare a field's type with a registered spec. */
const META_KEYS = new Set<string>([DATA_CLASS_KEY, "$schema"]);

const withoutMeta = (s: unknown): JsonObject =>
  isObject(s) ? Object.fromEntries(Object.entries(s).filter(([k]) => !META_KEYS.has(k))) : {};

/** The message variants of a kernel spec: its `oneOf` entries, or the schema itself for a lone method. */
function variants(id: string): JsonObject[] {
  const s = jsonSchema(spec(id));
  const list = Array.isArray(s.oneOf)
    ? s.oneOf.filter(isObject)
    : isObject(s.properties)
      ? [s]
      : [];
  if (list.length === 0) throw new Error(`${id}: no message variants in JSON Schema`);
  return list;
}

const methodsOf = (id: string): unknown[] =>
  variants(id)
    .map((v) => at(v, "properties", "method", "const"))
    .sort();

/** A schema and, recursively, its oneOf/anyOf alternatives: every object level a message can take. */
function objectLevels(s: unknown): JsonObject[] {
  if (!isObject(s)) return [];
  const alts = [s.oneOf, s.anyOf].flatMap((l) => (Array.isArray(l) ? l : []));
  return [s, ...alts.flatMap(objectLevels)];
}

/** Property names at the envelope level and inside params, result and error. */
function envelopePropertyNames(id: string): string[] {
  const envelope = objectLevels(jsonSchema(spec(id)));
  const props = envelope.flatMap((l) =>
    isObject(l.properties) ? Object.entries(l.properties) : [],
  );
  const inner = props
    .filter(([k]) => k === "params" || k === "result" || k === "error")
    .flatMap(([, s]) => objectLevels(s));
  return [...envelope, ...inner].flatMap((l) =>
    isObject(l.properties) ? Object.keys(l.properties) : [],
  );
}

/** The ipc-response result variant with the given status. */
function resultVariant(status: string): JsonObject {
  const found = objectLevels(at(jsonSchema(spec("ipc-response")), "properties", "result")).find(
    (l) => at(l, "properties", "status", "const") === status,
  );
  if (!found) throw new Error(`ipc-response: no ${status} result`);
  return found;
}

/** The params schema of a kernel method. */
function paramsOf(id: string, method: string): JsonObject {
  const v = variants(id).find((x) => at(x, "properties", "method", "const") === method);
  const params = at(v, "properties", "params");
  if (!isObject(params)) throw new Error(`${id}: no ${method} params`);
  return params;
}

// --- Fixtures -----------------------------------------------------------------------------------

interface FixtureCase {
  spec: string;
  file: string;
  doc: unknown;
}

/**
 * Sibling of an invalid fixture naming the Zod 4 issue it must fail with (docs/guides/change-a-spec.md).
 * `refine` names a REFINEMENTS id: Zod rejects the case, the plain JSON Schema does not.
 */
interface ExpectedIssue {
  code: string;
  path: (string | number)[];
  refine?: string;
}

const EXPECT_SUFFIX = ".expect.json";

const isCaseFile = (f: string): boolean => f.endsWith(".json") && !f.endsWith(EXPECT_SUFFIX);

const expectFileFor = (file: string): string => file.replace(/\.json$/, EXPECT_SUFFIX);

function loadCases(id: string, kind: "valid" | "invalid"): FixtureCase[] {
  return listFixtures(`${dirOf(id)}/${kind}`)
    .filter(isCaseFile)
    .map((file) => ({ spec: id, file, doc: readFixtureJson(`${dirOf(id)}/${kind}/${file}`) }));
}

function expectFiles(id: string, kind: "valid" | "invalid"): string[] {
  return listFixtures(`${dirOf(id)}/${kind}`).filter((f) => f.endsWith(EXPECT_SUFFIX));
}

function expectedIssue(c: FixtureCase): ExpectedIssue {
  return readFixtureJson<ExpectedIssue>(`${dirOf(c.spec)}/invalid/${expectFileFor(c.file)}`);
}

const validCases = IPC_IDS.flatMap((id) => loadCases(id, "valid"));
const invalidCases = IPC_IDS.flatMap((id) => loadCases(id, "invalid"));

const validOf = (id: string): FixtureCase[] => validCases.filter((c) => c.spec === id);

/** Invalid cases whose .expect.json carries a `refine` tag. */
const refineCases = (): { c: FixtureCase; refine: string }[] =>
  invalidCases.flatMap((c) => {
    const { refine } = expectedIssue(c);
    return refine === undefined ? [] : [{ c, refine }];
  });

function validDoc(id: string, file: string): JsonObject {
  const doc = readFixtureJson<unknown>(`${dirOf(id)}/valid/${file}`);
  if (!isObject(doc)) throw new Error(`${id}/${file}: not an object`);
  return structuredClone(doc);
}

const parses = (id: string, value: unknown): boolean => spec(id).safeParse(value).success;

const issuesOf = (id: string, value: unknown): ExpectedIssue[] =>
  (spec(id).safeParse(value).error?.issues ?? []).map((i) => ({
    code: i.code,
    path: i.path.map((p) => (typeof p === "number" ? p : String(p))),
  }));

/** A notes-stdio manifest with the given server id and approved tool names. */
function manifest(id: string, ...names: string[]): JsonObject {
  const doc = validDoc("capability-manifest", "notes-stdio.json");
  const approved = names.map((name) => ({ name }));
  return { ...doc, id, tools: { ...(doc.tools as JsonObject), approved } };
}

/** The notes-stdio manifest with one replaced secret entry. */
function withSecret(secret: JsonObject): JsonObject {
  return { ...validDoc("capability-manifest", "notes-stdio.json"), secrets: [secret] };
}

/** The calendar-http manifest with one network.allow entry. */
function withAllow(entry: string): JsonObject {
  const doc = validDoc("capability-manifest", "calendar-http.json");
  return { ...doc, network: { allow: [entry] } };
}

/** A base64url body of exactly n characters. */
const body = (n: number): string => "Ab9-_xYz0".repeat(Math.ceil(n / 9)).slice(0, n);

/** n characters of the standard base64 alphabet. */
const b64 = (n: number): string => "Zm9v+/Ab9".repeat(Math.ceil(n / 9)).slice(0, n);

// --- Tests --------------------------------------------------------------------------------------

describe("IPC and capability fixtures (specs/fixtures/<id>, latest version)", () => {
  it.each(IPC_IDS)("%s is registered with at least 1 valid and 2 invalid fixtures", (id) => {
    expect(specs[id], id).toBeDefined();
    expect(validOf(id).length).toBeGreaterThanOrEqual(1);
    expect(invalidCases.filter((c) => c.spec === id).length).toBeGreaterThanOrEqual(2);
  });

  it("the undirected ipc-request and ipc-event specs and fixtures are gone", () => {
    expect(specs["ipc-request"]).toBeUndefined();
    expect(specs["ipc-event"]).toBeUndefined();
    expect(() => listFixtures("ipc-request")).toThrow(/ENOENT/);
    expect(() => listFixtures("ipc-event")).toThrow(/ENOENT/);
  });

  it.each(validCases.map((c) => [`${c.spec}/valid/${c.file}`, c] as const))(
    "accepts %s",
    (_name, c) => {
      const result = spec(c.spec).safeParse(c.doc);
      expect(result.error?.issues ?? []).toEqual([]);
      expect(result.success).toBe(true);
    },
  );

  it.each(invalidCases.map((c) => [`${c.spec}/invalid/${c.file}`, c] as const))(
    "rejects %s with the issue named in its .expect.json",
    (_name, c) => {
      const want = expectedIssue(c);
      const keys = Object.keys(want).sort();
      expect([
        ["code", "path"],
        ["code", "path", "refine"],
      ]).toContainEqual(keys);
      const result = spec(c.spec).safeParse(c.doc);
      expect(result.success).toBe(false);
      const got = (result.error?.issues ?? []).map((i) => ({ code: i.code, path: [...i.path] }));
      expect(got).toContainEqual({ code: want.code, path: want.path });
    },
  );

  it.each(IPC_IDS)("%s: every invalid case has an .expect.json and none is orphaned", (id) => {
    const cases = listFixtures(`${dirOf(id)}/invalid`).filter(isCaseFile);
    const expects = expectFiles(id, "invalid");
    expect(expects.sort()).toEqual(cases.map(expectFileFor).sort());
    expect(expectFiles(id, "valid")).toEqual([]);
  });

  it.each(OBJECT_IDS)("%s is strict: an unknown key on any valid fixture is rejected", (id) => {
    expect(validOf(id).length).toBeGreaterThan(0);
    for (const c of validOf(id)) {
      expect({ file: c.file, ok: parses(id, c.doc) }).toEqual({ file: c.file, ok: true });
      expect({
        file: c.file,
        ok: parses(id, { ...(c.doc as JsonObject), zz_unknown: true }),
      }).toEqual({ file: c.file, ok: false });
    }
  });

  it("exported schemas are the registered specs", () => {
    const pairs: [string, z.ZodType][] = [
      ["run-handle", RunHandle],
      ["risk-class", RiskClass],
      ["ipc-host-request", IpcHostRequest],
      ["ipc-agent-request", IpcAgentRequest],
      ["ipc-host-event", IpcHostEvent],
      ["ipc-agent-event", IpcAgentEvent],
      ["ipc-response", IpcResponse],
      ["ipc-error", IpcError],
      ["ipc-cassette", IpcCassette],
      ["capability-manifest", CapabilityManifest],
    ];
    for (const [id, schema] of pairs) {
      expect({ id, schema: jsonSchema(schema) }).toEqual({ id, schema: jsonSchema(spec(id)) });
    }
  });
});

describe("Zod-only refinements (x-hn-refine)", () => {
  it("REFINEMENTS names each manifest rule with a one-line rule", () => {
    expect(Object.keys(REFINEMENTS)).toEqual(expect.arrayContaining(MANIFEST_RULES));
    for (const [id, rule] of Object.entries(REFINEMENTS)) {
      expect({ id, rule }).toEqual({ id, rule: expect.stringMatching(/^\S[^\n]*$/) });
    }
  });

  it("capability-manifest JSON Schema lists its refinements in x-hn-refine", () => {
    const declared = jsonSchema(spec("capability-manifest"))[REFINE_KEY];
    expect(declared).toEqual(MANIFEST_RULES);
  });

  it("every .expect.json refine is a REFINEMENTS key listed in its spec's x-hn-refine", () => {
    const tagged = refineCases();
    expect(tagged.length).toBeGreaterThan(0);
    for (const { c, refine } of tagged) {
      const name = `${c.spec}/invalid/${c.file}`;
      const declared = jsonSchema(spec(c.spec))[REFINE_KEY];
      expect({ name, known: Object.hasOwn(REFINEMENTS, refine) }).toEqual({ name, known: true });
      expect({ name, declared }).toEqual({ name, declared: expect.arrayContaining([refine]) });
    }
  });

  it.each(IPC_IDS)(
    "%s: every x-hn-refine id is a REFINEMENTS key with a tagged invalid fixture",
    (id) => {
      const declared = jsonSchema(spec(id))[REFINE_KEY] ?? [];
      expect(Array.isArray(declared)).toBe(true);
      const tagged = new Set(
        refineCases()
          .filter(({ c }) => c.spec === id)
          .map(({ refine }) => refine),
      );
      for (const r of declared as unknown[]) {
        expect({ id, r, known: Object.hasOwn(REFINEMENTS, String(r)) }).toEqual({
          id,
          r,
          known: true,
        });
        expect({ id, r, tagged: tagged.has(String(r)) }).toEqual({ id, r, tagged: true });
      }
    },
  );
});

describe("kernel API coverage", () => {
  it("HOST_TO_AGENT_METHODS and AGENT_TO_HOST_METHODS list the kernel API by direction", () => {
    expect([...HOST_TO_AGENT_METHODS]).toEqual(HOST_METHODS);
    expect([...AGENT_TO_HOST_METHODS]).toEqual(AGENT_METHODS);
  });

  it.each(KERNEL_IDS)("%s JSON Schema methods are exactly its direction's methods", (id) => {
    expect(methodsOf(id)).toEqual([...(KERNEL[id]?.methods ?? [])].sort());
  });

  it("each direction's specs carry exactly that direction's method list", () => {
    const union = (ids: string[]) => ids.flatMap(methodsOf).sort();
    expect(union(HOST_IDS)).toEqual([...HOST_TO_AGENT_METHODS].sort());
    expect(union(AGENT_IDS)).toEqual([...AGENT_TO_HOST_METHODS].sort());
  });

  it.each(KERNEL_IDS)("%s has a valid fixture for every method it carries", (id) => {
    const covered = new Set(validOf(id).map((c) => (c.doc as JsonObject).method));
    const methods = KERNEL[id]?.methods ?? [];
    expect(methods.length).toBeGreaterThan(0);
    expect(methods.filter((m) => !covered.has(m))).toEqual([]);
  });

  it("ipc-response has a valid fixture for every result status", () => {
    const statuses = objectLevels(at(jsonSchema(spec("ipc-response")), "properties", "result"))
      .map((l) => at(l, "properties", "status", "const"))
      .filter((s) => typeof s === "string");
    expect(statuses.sort()).toEqual([...RESULT_STATUSES].sort());
    const covered = new Set(
      validOf("ipc-response").map((c) => at(c.doc, "result", "status") as string),
    );
    expect(RESULT_STATUSES.filter((s) => !covered.has(s))).toEqual([]);
  });

  it("C-29 ok results carry status, content and taint only: all tool output is untrusted", () => {
    const ok = resultVariant("ok");
    expect(Object.keys(at(ok, "properties") as JsonObject).sort()).toEqual([
      "content",
      "status",
      "taint",
    ]);
    const doc = validDoc("ipc-response", "ok.json");
    (doc.result as JsonObject).untrusted = true;
    expect(issuesOf("ipc-response", doc)).toContainEqual({
      code: "unrecognized_keys",
      path: ["result"],
    });
  });

  it("C-29 failed results require a code and a taint; content is optional", () => {
    const failed = resultVariant("failed");
    expect(Object.keys(at(failed, "properties") as JsonObject).sort()).toEqual([
      "code",
      "content",
      "status",
      "taint",
    ]);
    expect([...(failed.required as string[])].sort()).toEqual(["code", "status", "taint"]);
    expect(at(failed, "properties", "content", DATA_CLASS_KEY)).toBe("local_only");
  });

  it("run.resume is breaking: the v0 frame lacks the run and its state", () => {
    const v0 = readFixtureJson<unknown>("ipc-host-request/v0/valid/run-resume.json");
    for (const field of ["run_id", "agent", "tier", "tools", "state"]) {
      expect(issuesOf("ipc-host-request", v0).map((i) => i.path)).toContainEqual(["params", field]);
    }
  });

  it("state is one definition, local_only, 1..4194304 characters", () => {
    const resume = at(paramsOf("ipc-host-request", "run.resume"), "properties", "state");
    const pause = at(paramsOf("ipc-agent-request", "run.pause"), "properties", "state");
    expect(resume).toEqual(pause);
    expect(resume).toMatchObject({
      type: "string",
      minLength: 1,
      maxLength: 4194304,
      [DATA_CLASS_KEY]: "local_only",
    });
    const doc = validDoc("ipc-agent-request", "run-pause.json");
    for (const [n, ok] of [
      [4194304, true],
      [4194305, false],
    ] as const) {
      const params = { ...(doc.params as JsonObject), state: "s".repeat(n) };
      expect({ n, ok: parses("ipc-agent-request", { ...doc, params }) }).toEqual({ n, ok });
    }
  });

  it.each([
    ["ipc-agent-request", "model-call.json", "body", "local_only", 4194304],
    ["ipc-host-event", "model-chunk.json", "data", "local_only", 16384],
  ] as const)("%s %s: params.%s is %s text of 1..%i characters", (id, file, field, cls, max) => {
    const doc = validDoc(id, file);
    const params = doc.params as JsonObject;
    expect(at(paramsOf(id, String(doc.method)), "properties", field)).toMatchObject({
      type: "string",
      minLength: 1,
      maxLength: max,
      [DATA_CLASS_KEY]: cls,
    });
    for (const [n, ok] of [
      [max, true],
      [max + 1, false],
    ] as const) {
      const next = { ...doc, params: { ...params, [field]: "d".repeat(n) } };
      expect({ n, ok: parses(id, next) }).toEqual({ n, ok });
    }
  });

  it.each([
    ["local", true],
    ["small", true],
    ["large", true],
    ["inherit", false],
  ] as const)("model.call on tier %s is %s: agentd has resolved inherit", (tier, ok) => {
    const doc = validDoc("ipc-agent-request", "model-call.json");
    const params = { ...(doc.params as JsonObject), tier };
    expect(parses("ipc-agent-request", { ...doc, params })).toBe(ok);
  });

  it.each([
    [199, false],
    [200, true],
    [499, true],
    [599, true],
    [600, false],
    [200.5, false],
  ] as const)("an answered result with http_status %s is %s", (status, ok) => {
    const doc = validDoc("ipc-response", "answered.json");
    const result = { status: "answered", http_status: status };
    expect(parses("ipc-response", { ...doc, result })).toBe(ok);
  });

  it("run.start carries the run's definition and brief, and no state", () => {
    const start = paramsOf("ipc-host-request", "run.start");
    const fields = Object.keys(at(start, "properties") as JsonObject).sort();
    expect(fields).toEqual(
      [...RUN_FIELDS, ...OPTIONAL_RUN_FIELDS, "brief", "brief_trusted", "handle"].sort(),
    );
    expect([...(start.required as string[])].sort()).toEqual(
      [...RUN_FIELDS, "brief", "brief_trusted", "handle"].sort(),
    );
  });

  it("run.start and run.resume are breaking: a v1 frame lacks the run's definition", () => {
    for (const file of ["run-start.json", "run-resume.json"]) {
      const v1 = readFixtureJson<unknown>(`ipc-host-request/v1/valid/${file}`);
      const paths = issuesOf("ipc-host-request", v1).map((i) => i.path);
      for (const field of ["instructions", "job", "max_turns", "routing"]) {
        expect(paths).toContainEqual(["params", field]);
      }
      expect(paths).toContainEqual(["params", "tools", 0]);
    }
  });

  it.each(["run.start", "run.resume"])(
    "C-04 %s routing is a model-routing, and prompt text is local_only",
    (method) => {
      const fields = at(paramsOf("ipc-host-request", method), "properties") as JsonObject;
      expect(withoutMeta(fields.routing)).toEqual(withoutMeta(jsonSchema(spec("model-routing"))));
      for (const field of [
        fields.harness,
        fields.instructions,
        at(fields.home, "properties", "entries", "items"),
        at(fields.notes, "properties", "entries", "items"),
        at(fields.agents, "properties", "entries", "items", "properties", "description"),
        fields.output_schema,
        at(fields.tools, "items", "properties", "description"),
        at(fields.tools, "items", "properties", "input_schema"),
      ]) {
        expect(at(field, DATA_CLASS_KEY)).toBe("local_only");
      }
    },
  );

  it.each([
    ["harness", 65536],
    ["instructions", 65536],
    ["description", 16384],
  ] as const)("run.start %s is at most %i characters", (field, max) => {
    const doc = validDoc("ipc-host-request", "run-start.json");
    for (const [n, ok] of [
      [max, true],
      [max + 1, false],
    ] as const) {
      const params = structuredClone(doc.params) as JsonObject & { tools: JsonObject[] };
      const target = field === "description" ? (params.tools[0] as JsonObject) : params;
      target[field] = "d".repeat(n);
      expect({ n, ok: parses("ipc-host-request", { ...doc, params }) }).toEqual({ n, ok });
    }
  });

  it.each(["home", "notes"])("run.start %s holds 1..200 entries of 1..4096 characters", (layer) => {
    const doc = validDoc("ipc-host-request", "run-start.json");
    for (const [count, length, ok] of [
      [1, 4096, true],
      [200, 1, true],
      [201, 1, false],
      [1, 4097, false],
      [1, 0, false],
    ] as const) {
      const entries = Array.from({ length: count }, () => "d".repeat(length));
      const params = { ...(doc.params as JsonObject), [layer]: { entries, left_out: 0 } };
      expect({ count, length, ok: parses("ipc-host-request", { ...doc, params }) }).toEqual({
        count,
        length,
        ok,
      });
    }
  });

  it("run.start agents holds 1..32 agents", () => {
    const doc = validDoc("ipc-host-request", "run-start.json");
    const agent = { id: "synthetic", description: "Synthetic.", trusted: false };
    for (const [count, ok] of [
      [1, true],
      [32, true],
      [33, false],
    ] as const) {
      const agents = { entries: Array.from({ length: count }, () => agent), left_out: 0 };
      const params = { ...(doc.params as JsonObject), agents };
      expect({ count, ok: parses("ipc-host-request", { ...doc, params }) }).toEqual({ count, ok });
    }
  });

  it("ipc-error id is a non-negative integer or null (JSON-RPC parse errors reply with id null)", () => {
    const doc = validDoc("ipc-error", "unknown-method.json");
    for (const [id, ok] of [
      [null, true],
      [0, true],
      [8, true],
      [-1, false],
      [1.5, false],
      ["1", false],
    ] as const) {
      expect({ id, ok: parses("ipc-error", { ...doc, id }) }).toEqual({ id, ok });
    }
    const { id: _omit, ...noId } = doc;
    expect(parses("ipc-error", noId)).toBe(false);
  });
});

describe("run-scope handles (C-10)", () => {
  it.each(KERNEL_IDS)("C-10 every %s message carries a run-scope handle", (id) => {
    const handleType = withoutMeta(jsonSchema(spec("run-handle")));
    expect(handleType.pattern).toEqual(expect.any(String));
    const vs = variants(id);
    expect(vs.length).toBe(KERNEL[id]?.methods.length);
    for (const v of vs) {
      const method = at(v, "properties", "method", "const");
      const params = at(v, "properties", "params");
      const handle = at(params, "properties", "handle");
      expect({ id, method, params: v.required }).toEqual({
        id,
        method,
        params: expect.arrayContaining(["params"]),
      });
      expect({ id, method, handle: at(params, "required") }).toEqual({
        id,
        method,
        handle: expect.arrayContaining(["handle"]),
      });
      expect({ id, method, type: withoutMeta(handle) }).toEqual({ id, method, type: handleType });
      expect({ id, method, cls: at(handle, DATA_CLASS_KEY) }).toEqual({
        id,
        method,
        cls: "local_only",
      });
    }
  });

  it.each(KERNEL_IDS)("C-10 every valid %s fails without params.handle", (id) => {
    expect(validOf(id).length).toBeGreaterThan(0);
    for (const c of validOf(id)) {
      const doc = structuredClone(c.doc) as JsonObject;
      delete (doc.params as JsonObject).handle;
      expect({ file: c.file, issues: issuesOf(id, doc) }).toEqual({
        file: c.file,
        issues: expect.arrayContaining([{ code: "invalid_type", path: ["params", "handle"] }]),
      });
    }
  });

  it.each([22, 23, 43, 86])("RunHandle accepts a %i-character base64url body", (n) => {
    expect(RunHandle.safeParse(`rh_${body(n)}`).success).toBe(true);
    expect(parses("run-handle", `rh_${body(n)}`)).toBe(true);
  });

  it.each([
    ["a 21-character body (under 128 bits)", `rh_${body(21)}`],
    ["an 87-character body", `rh_${body(87)}`],
    ["no rh_ prefix", body(25)],
    ["an uppercase prefix", `RH_${body(22)}`],
    ["a dash prefix", `rh-${body(22)}`],
    ["a '+' character", `rh_${body(21)}+`],
    ["a '/' character", `rh_/${body(21)}`],
    ["'=' padding", `rh_${body(22)}==`],
    ["an empty string", ""],
  ])("RunHandle rejects %s", (_name, value) => {
    expect(RunHandle.safeParse(value).success).toBe(false);
    expect(parses("run-handle", value)).toBe(false);
  });
});

describe("approval binding (C-13)", () => {
  it.each([
    [HASH, true],
    [`sha256:${"f".repeat(64)}`, true],
    [`sha256:${"F".repeat(64)}`, false],
    [`sha256:${"0".repeat(63)}`, false],
    [`sha256:${"0".repeat(65)}`, false],
    [`sha512:${"0".repeat(64)}`, false],
    [`sha256-${"0".repeat(64)}`, false],
    ["0".repeat(64), false],
    ["", false],
  ] as const)("CallHash on %j is %s", (value, ok) => {
    expect(CallHash.safeParse(value).success).toBe(ok);
  });

  it("C-13 resume is bound to the host approval and call hash", () => {
    const id = "ipc-host-request";
    const resume = validDoc(id, "run-resume.json");
    expect(parses(id, resume)).toBe(true);
    /** run-resume.json with its params replaced by `patch` applied to a copy. */
    const resumeWith = (patch: Record<string, unknown>, drop: string[] = []): JsonObject => {
      const params = { ...(resume.params as JsonObject), ...patch };
      for (const k of drop) delete params[k];
      return { ...resume, params };
    };

    expect(issuesOf(id, resumeWith({}, ["approval_id"]))).toContainEqual({
      code: "invalid_type",
      path: ["params", "approval_id"],
    });
    expect(issuesOf(id, resumeWith({}, ["call_hash"]))).toContainEqual({
      code: "invalid_type",
      path: ["params", "call_hash"],
    });

    const byCallId = resumeWith({ call_id: "01JD0000000000000000000003" }, [
      "approval_id",
      "call_hash",
    ]);
    expect(parses(id, byCallId)).toBe(false);
    expect(issuesOf(id, byCallId)).toContainEqual({ code: "unrecognized_keys", path: ["params"] });

    expect(issuesOf(id, resumeWith({ call_hash: `sha256:${"A".repeat(64)}` }))).toContainEqual({
      code: "invalid_format",
      path: ["params", "call_hash"],
    });
    expect(parses(id, resumeWith({ decision: "auto" }))).toBe(false);
  });

  it("C-13 resume and interrupted carry the same CallHash type", () => {
    const hashType = withoutMeta(jsonSchema(CallHash));
    expect(hashType.pattern).toEqual(expect.any(String));
    const resume = paramsOf("ipc-host-request", "run.resume");
    expect(Object.keys(at(resume, "properties") as JsonObject).sort()).toEqual(
      [
        ...RUN_FIELDS,
        "approval_id",
        "call_hash",
        "decision",
        ...OPTIONAL_RUN_FIELDS,
        "handle",
        "state",
      ].sort(),
    );
    expect(withoutMeta(at(resume, "properties", "call_hash"))).toEqual(hashType);

    const interrupted = resultVariant("interrupted");
    expect(interrupted.required).toEqual(
      expect.arrayContaining(["status", "approval_id", "call_hash"]),
    );
    expect(withoutMeta(at(interrupted, "properties", "call_hash"))).toEqual(hashType);
  });

  it("C-13 an interrupted result without its call hash is rejected", () => {
    const doc = validDoc("ipc-response", "interrupted.json");
    expect(parses("ipc-response", doc)).toBe(true);
    delete (doc.result as JsonObject).call_hash;
    expect(issuesOf("ipc-response", doc)).toContainEqual({
      code: "invalid_type",
      path: ["result", "call_hash"],
    });
  });
});

describe("capability manifest (C-14, C-16, C-21)", () => {
  it.each([
    ["search", true],
    ["create_page", true],
    ["create-event", true],
    ["A1-b_c", true],
    ["x", true],
    ["", false],
    ["create__page", false],
    ["_search", false],
    ["search_", false],
    ["search.v2", false],
    ["search page", false],
  ] as const)("TOOL_ID on %j is %s, the same as the C-14 grammar's ID part", (id, ok) => {
    expect(TOOL_ID).toBeInstanceOf(RegExp);
    expect(TOOL_ID.flags).toBe("");
    expect(TOOL_ID.test(id)).toBe(ok);
    expect(TOOL_NAME_GRAMMAR.test(`mcp__srv__${id}`)).toBe(ok);
  });

  it("C-14 capability manifest tool names", () => {
    expect(validOf("capability-manifest").length).toBeGreaterThanOrEqual(2);
    // The server's own names: those that are no C-14 name are allowed, and hostd makes one from them.
    for (const name of ["search", "listEvents", "calendar.events.list", "a__b", "k".repeat(128)]) {
      expect({ name, ok: parses("capability-manifest", manifest("notes", name)) }).toEqual({
        name,
        ok: true,
      });
    }
    for (const name of ["", "search page", "notes/search", "k".repeat(129)]) {
      expect(issuesOf("capability-manifest", manifest("notes", name))).toEqual([
        { code: "invalid_format", path: ["tools", "approved", 0, "name"] },
      ]);
    }
  });

  it("C-04 data_out is required and not less private than data_in", () => {
    const doc = validDoc("capability-manifest", "notes-stdio.json");
    const { data_out: _omit, ...unstated } = doc;
    expect(issuesOf("capability-manifest", unstated)).toContainEqual({
      code: "invalid_value",
      path: ["data_out"],
    });
    const order = ["shareable", "pseudonymizable", "local_only"];
    for (const [sent, data_in] of order.entries()) {
      for (const [answered, data_out] of order.entries()) {
        const value = { ...doc, data_in: ["shareable", data_in], data_out };
        expect({ data_in, data_out, issues: issuesOf("capability-manifest", value) }).toEqual({
          data_in,
          data_out,
          issues: answered < sent ? [{ code: "custom", path: ["data_out"] }] : [],
        });
      }
    }
  });

  it("no field of a tool equals or begins another, segment by segment", () => {
    const withFields = (...fields: string[]) => {
      const doc = manifest("notes", "search");
      const tools = { ...(doc.tools as JsonObject), approved: [{ name: "search", fields }] };
      return issuesOf("capability-manifest", { ...doc, tools });
    };
    const later = [{ code: "custom", path: ["tools", "approved", 0, "fields", 1] }];
    expect(withFields("/a/b", "/a/b")).toEqual(later);
    expect(withFields("/a", "/a/b")).toEqual(later);
    expect(withFields("/a/*/c", "/a")).toEqual(later);
    expect(withFields("/a/b", "/a/bc", "/a/*/b")).toEqual([]);
  });

  it("server id is 1..48 characters and matches TOOL_ID", () => {
    expect(parses("capability-manifest", manifest("a".repeat(48), "k"))).toBe(true);
    expect(parses("capability-manifest", manifest("a".repeat(49), "k"))).toBe(false);
    expect(parses("capability-manifest", manifest("", "k"))).toBe(false);
    expect(parses("capability-manifest", manifest("bad__id", "k"))).toBe(false);
  });

  it("C-16 mcp-stdio requires a full sha512 integrity pin", () => {
    const doc = validDoc("capability-manifest", "notes-stdio.json");
    expect(parses("capability-manifest", doc)).toBe(true);
    const { integrity: _omit, ...unpinned } = doc;
    expect(issuesOf("capability-manifest", unpinned)).toContainEqual({
      code: "invalid_type",
      path: ["integrity"],
    });
    expect(parses("capability-manifest", { ...doc, integrity: `sha512-${b64(86)}==` })).toBe(true);
    for (const integrity of [
      "sha512-",
      "sha512-AAAA",
      `sha512-${b64(85)}==`,
      `sha512-${b64(87)}=`,
      `sha512-${b64(86)}`,
      `sha512-${b64(88)}`,
      `sha512-${b64(86)}==${b64(4)}`,
      `sha512-${b64(84)}-_==`,
      `sha384-${b64(64)}`,
      "sha256-dGVzdA==",
    ]) {
      expect({ integrity, ok: parses("capability-manifest", { ...doc, integrity }) }).toEqual({
        integrity,
        ok: false,
      });
    }
  });

  it("C-21 manifest secrets are vault references, never values", () => {
    for (const vault of ["notes/oauth", "notes/oauth/v2", "a/b/c/d", "n0tes_x-y/k", "x/y"]) {
      expect({ vault, ok: parses("capability-manifest", withSecret({ env: "T", vault })) }).toEqual(
        { vault, ok: true },
      );
    }
    for (const vault of [
      "ghp_ExampleTokenNotReal0000",
      "notes",
      "Notes/OAuth",
      "notes//oauth",
      "/notes/oauth",
      "notes/oauth/",
      "a/b/c/d/e",
      "_notes/oauth",
      "notes/-oauth",
      "notes/oauth key",
      `${"a".repeat(65)}/oauth`,
      "",
    ]) {
      expect({ vault, ok: parses("capability-manifest", withSecret({ env: "T", vault })) }).toEqual(
        { vault, ok: false },
      );
    }
    expect(
      parses(
        "capability-manifest",
        withSecret({ env: "T", vault: "notes/oauth", value: "not-a-real-token" }),
      ),
    ).toBe(false);
  });

  it("network.allow entries are host:port with a port in 1..65535", () => {
    for (const entry of [
      "mcp.calendar.example.test:1",
      "mcp.calendar.example.test:443",
      "mcp.calendar.example.test:8080",
      "mcp.calendar.example.test:59999",
      "mcp.calendar.example.test:65535",
    ]) {
      expect({ entry, ok: parses("capability-manifest", withAllow(entry)) }).toEqual({
        entry,
        ok: true,
      });
    }
    for (const entry of [
      "mcp.calendar.example.test:0",
      "mcp.calendar.example.test:00443",
      "mcp.calendar.example.test:65536",
      "mcp.calendar.example.test:70000",
      "mcp.calendar.example.test:99999",
      "mcp.calendar.example.test",
      "https://mcp.calendar.example.test:443",
    ]) {
      expect({ entry, ok: parses("capability-manifest", withAllow(entry)) }).toEqual({
        entry,
        ok: false,
      });
    }
  });

  it("mcp-http accepts only an https:// url", () => {
    const doc = validDoc("capability-manifest", "calendar-http.json");
    expect(parses("capability-manifest", doc)).toBe(true);
    for (const url of ["http://mcp.calendar.example.test/v1", "mcp.calendar.example.test", ""]) {
      expect({ url, ok: parses("capability-manifest", { ...doc, url }) }).toEqual({
        url,
        ok: false,
      });
    }
    expect(parses("capability-manifest", { ...doc, url: "https://mcp.example.test" })).toBe(true);
  });

  it("an unknown kind is rejected", () => {
    const doc = validDoc("capability-manifest", "notes-stdio.json");
    expect(parses("capability-manifest", { ...doc, kind: "mcp-sse" })).toBe(false);
  });
});

describe("caller identity is the socket (C-09)", () => {
  it("C-09 hostd rejects host-direction frames read from the agentd socket", () => {
    const frames = HOST_IDS.flatMap(validOf);
    const methods = new Set(frames.map((c) => (c.doc as JsonObject).method));
    expect(HOST_METHODS.filter((m) => !methods.has(m))).toEqual([]);
    for (const c of frames) {
      const name = `${c.spec}/${c.file}`;
      expect({
        name,
        request: IpcAgentRequest.safeParse(c.doc).success,
        event: IpcAgentEvent.safeParse(c.doc).success,
      }).toEqual({ name, request: false, event: false });
    }
  });

  it("C-09 agent-direction frames are rejected by the host-direction schemas", () => {
    const frames = AGENT_IDS.flatMap(validOf);
    const methods = new Set(frames.map((c) => (c.doc as JsonObject).method));
    expect(AGENT_METHODS.filter((m) => !methods.has(m))).toEqual([]);
    for (const c of frames) {
      const name = `${c.spec}/${c.file}`;
      expect({
        name,
        request: IpcHostRequest.safeParse(c.doc).success,
        event: IpcHostEvent.safeParse(c.doc).success,
      }).toEqual({ name, request: false, event: false });
    }
  });

  it.each(ENVELOPE_IDS)(
    "C-09 %s has no caller-identity property at envelope or params level",
    (id) => {
      const names = envelopePropertyNames(id);
      expect(names).toContain("jsonrpc");
      const offenders = names.filter((n) =>
        n
          .toLowerCase()
          .split(/[_-]/)
          .some((t) => IDENTITY_TOKENS.has(t)),
      );
      expect(offenders).toEqual([]);
    },
  );

  it.each(KERNEL_IDS)("C-09 %s params are strict: a caller-identity field is rejected", (id) => {
    expect(validOf(id).length).toBeGreaterThan(0);
    for (const c of validOf(id)) {
      for (const key of ["caller", "pid", "peer_uid"]) {
        const doc = structuredClone(c.doc) as JsonObject;
        (doc.params as JsonObject)[key] = 1;
        expect({ file: c.file, key, ok: parses(id, doc) }).toEqual({
          file: c.file,
          key,
          ok: false,
        });
      }
    }
  });
});

describe("enums", () => {
  it("RiskClass lists exactly read, draft, reversible, irreversible, money", () => {
    expect(RiskClass.options).toEqual(["read", "draft", "reversible", "irreversible", "money"]);
  });

  it("ModelTier lists exactly local, small, large, inherit", () => {
    expect(ModelTier.options).toEqual(["local", "small", "large", "inherit"]);
  });
});
