import { listFixtures, readFixtureJson } from "@hn/testkit";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  CapabilityManifest,
  DATA_CLASS_KEY,
  IpcError,
  IpcEvent,
  IpcRequest,
  IpcResponse,
  KERNEL_EVENT_METHODS,
  KERNEL_REQUEST_METHODS,
  ModelTier,
  RiskClass,
  RunHandle,
  specs,
  TOOL_ID,
  TOOL_NAME_GRAMMAR,
  ToolName,
} from "./index";

// WS01-P0-04: IPC kernel API envelopes (C-09, C-10) and the capability manifest (C-14, C-16, C-21).
// Expected shape written out from docs/architecture/04 and 08. Module-level code uses only these literals,
// so a missing export fails each test rather than the whole file.

const IPC_IDS = [
  "run-handle",
  "risk-class",
  "ipc-request",
  "ipc-response",
  "ipc-error",
  "ipc-event",
  "capability-manifest",
] as const;

/** Specs whose documents are JSON objects (the rest are scalar specs). */
const OBJECT_IDS = ["ipc-request", "ipc-response", "ipc-error", "ipc-event", "capability-manifest"];

const ENVELOPE_IDS = ["ipc-request", "ipc-response", "ipc-error", "ipc-event"];

const REQUEST_METHODS = ["run.start", "run.resume", "run.cancel", "tool.call", "run.finish"];
const EVENT_METHODS = ["run.usage", "run.expired"];
const RESULT_STATUSES = ["ack", "ok", "interrupted", "denied"];

/** Property-name tokens that would carry a caller identity; identity is the socket (C-09). */
const IDENTITY_TOKENS = new Set(["caller", "pid", "uid", "peer", "process"]);

/** 40 characters: with `mcp__` and `__`, a tool key of 17 makes exactly 64. */
const LONG_SERVER_ID = "synthetic-notes-server-for-length-checks";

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

/** The `oneOf` variants of a discriminated-union spec. */
function variants(id: string): JsonObject[] {
  const list = jsonSchema(spec(id)).oneOf;
  if (!Array.isArray(list) || list.length === 0) throw new Error(`${id}: no oneOf in JSON Schema`);
  return list.filter(isObject);
}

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

// --- Fixtures -----------------------------------------------------------------------------------

interface FixtureCase {
  spec: string;
  file: string;
  doc: unknown;
}

/** Sibling of an invalid fixture naming the Zod 4 issue it must fail with (docs/guides/change-a-spec.md). */
interface ExpectedIssue {
  code: string;
  path: (string | number)[];
}

const EXPECT_SUFFIX = ".expect.json";

const isCaseFile = (f: string): boolean => f.endsWith(".json") && !f.endsWith(EXPECT_SUFFIX);

const expectFileFor = (file: string): string => file.replace(/\.json$/, EXPECT_SUFFIX);

function loadCases(id: string, kind: "valid" | "invalid"): FixtureCase[] {
  return listFixtures(`${id}/v0/${kind}`)
    .filter(isCaseFile)
    .map((file) => ({ spec: id, file, doc: readFixtureJson(`${id}/v0/${kind}/${file}`) }));
}

function expectFiles(id: string, kind: "valid" | "invalid"): string[] {
  return listFixtures(`${id}/v0/${kind}`).filter((f) => f.endsWith(EXPECT_SUFFIX));
}

function expectedIssue(c: FixtureCase): ExpectedIssue {
  return readFixtureJson<ExpectedIssue>(`${c.spec}/v0/invalid/${expectFileFor(c.file)}`);
}

const validCases = IPC_IDS.flatMap((id) => loadCases(id, "valid"));
const invalidCases = IPC_IDS.flatMap((id) => loadCases(id, "invalid"));

const validOf = (id: string): FixtureCase[] => validCases.filter((c) => c.spec === id);

function validDoc(id: string, file: string): JsonObject {
  const doc = readFixtureJson<unknown>(`${id}/v0/valid/${file}`);
  if (!isObject(doc)) throw new Error(`${id}/${file}: not an object`);
  return structuredClone(doc);
}

const parses = (id: string, value: unknown): boolean => spec(id).safeParse(value).success;

const issuesOf = (id: string, value: unknown): ExpectedIssue[] =>
  (spec(id).safeParse(value).error?.issues ?? []).map((i) => ({
    code: i.code,
    path: i.path.map((p) => (typeof p === "number" ? p : String(p))),
  }));

/** A notes-stdio manifest with the given server id and tool risk map. */
function manifest(id: string, risk: Record<string, string>): JsonObject {
  const doc = validDoc("capability-manifest", "notes-stdio.json");
  return { ...doc, id, tools: { ...(doc.tools as JsonObject), risk } };
}

/** A base64url body of exactly n characters. */
const body = (n: number): string => "Ab9-_xYz0".repeat(Math.ceil(n / 9)).slice(0, n);

// --- Tests --------------------------------------------------------------------------------------

describe("IPC and capability fixtures (specs/fixtures/<id>/v0)", () => {
  it.each(IPC_IDS)("%s is registered with at least 1 valid and 2 invalid fixtures", (id) => {
    expect(specs[id], id).toBeDefined();
    expect(validOf(id).length).toBeGreaterThanOrEqual(1);
    expect(invalidCases.filter((c) => c.spec === id).length).toBeGreaterThanOrEqual(2);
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
      expect(Object.keys(want).sort()).toEqual(["code", "path"]);
      const result = spec(c.spec).safeParse(c.doc);
      expect(result.success).toBe(false);
      const got = (result.error?.issues ?? []).map((i) => ({ code: i.code, path: [...i.path] }));
      expect(got).toContainEqual({ code: want.code, path: want.path });
    },
  );

  it.each(IPC_IDS)("%s: every invalid case has an .expect.json and none is orphaned", (id) => {
    const cases = listFixtures(`${id}/v0/invalid`).filter(isCaseFile);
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
      ["ipc-request", IpcRequest],
      ["ipc-response", IpcResponse],
      ["ipc-error", IpcError],
      ["ipc-event", IpcEvent],
      ["capability-manifest", CapabilityManifest],
    ];
    for (const [id, schema] of pairs) {
      expect({ id, schema: jsonSchema(schema) }).toEqual({ id, schema: jsonSchema(spec(id)) });
    }
  });
});

describe("kernel API coverage", () => {
  it("KERNEL_REQUEST_METHODS and KERNEL_EVENT_METHODS list the kernel API", () => {
    expect([...KERNEL_REQUEST_METHODS]).toEqual(REQUEST_METHODS);
    expect([...KERNEL_EVENT_METHODS]).toEqual(EVENT_METHODS);
  });

  it("ipc-request has a valid fixture for every KERNEL_REQUEST_METHODS entry", () => {
    const covered = new Set(validOf("ipc-request").map((c) => (c.doc as JsonObject).method));
    expect(KERNEL_REQUEST_METHODS.length).toBe(REQUEST_METHODS.length);
    expect(KERNEL_REQUEST_METHODS.filter((m: string) => !covered.has(m))).toEqual([]);
  });

  it("ipc-event has a valid fixture for every KERNEL_EVENT_METHODS entry", () => {
    const covered = new Set(validOf("ipc-event").map((c) => (c.doc as JsonObject).method));
    expect(KERNEL_EVENT_METHODS.length).toBe(EVENT_METHODS.length);
    expect(KERNEL_EVENT_METHODS.filter((m: string) => !covered.has(m))).toEqual([]);
  });

  it("ipc-response has a valid fixture for every result status (ack, ok, interrupted, denied)", () => {
    const statuses = objectLevels(at(jsonSchema(spec("ipc-response")), "properties", "result"))
      .map((l) => at(l, "properties", "status", "const"))
      .filter((s) => typeof s === "string");
    expect(statuses.sort()).toEqual([...RESULT_STATUSES].sort());
    const covered = new Set(
      validOf("ipc-response").map((c) => at(c.doc, "result", "status") as string),
    );
    expect(RESULT_STATUSES.filter((s) => !covered.has(s))).toEqual([]);
  });

  it("request and event methods in JSON Schema are exactly the kernel methods", () => {
    const methods = (id: string) =>
      variants(id)
        .map((v) => at(v, "properties", "method", "const"))
        .sort();
    expect(methods("ipc-request")).toEqual([...REQUEST_METHODS].sort());
    expect(methods("ipc-event")).toEqual([...EVENT_METHODS].sort());
  });
});

describe("run-scope handles (C-10)", () => {
  it("C-10 every kernel message carries a run-scope handle", () => {
    const handleType = withoutMeta(jsonSchema(spec("run-handle")));
    expect(handleType.pattern).toEqual(expect.any(String));
    for (const id of ["ipc-request", "ipc-event"]) {
      for (const v of variants(id)) {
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
    }
  });

  it("every valid request and event fails without params.handle", () => {
    for (const id of ["ipc-request", "ipc-event"]) {
      expect(validOf(id).length).toBeGreaterThan(0);
      for (const c of validOf(id)) {
        const doc = structuredClone(c.doc) as JsonObject;
        delete (doc.params as JsonObject).handle;
        expect({ file: c.file, issues: issuesOf(id, doc) }).toEqual({
          file: c.file,
          issues: expect.arrayContaining([{ code: "invalid_type", path: ["params", "handle"] }]),
        });
      }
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

describe("capability manifest (C-14, C-16)", () => {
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
    for (const c of validOf("capability-manifest")) {
      const doc = c.doc as JsonObject;
      const id = String(doc.id);
      expect({ file: c.file, id: TOOL_ID.test(id) }).toEqual({ file: c.file, id: true });
      const keys = Object.keys(at(doc, "tools", "risk") as JsonObject);
      expect(keys.length).toBeGreaterThan(0);
      for (const k of keys) {
        const name = `mcp__${id}__${k}`;
        expect({ name, key: TOOL_ID.test(k) }).toEqual({ name, key: true });
        expect({ name, ok: ToolName.safeParse(name).success }).toEqual({ name, ok: true });
      }
    }
  });

  it("C-14 a risk key containing __ is rejected at its path", () => {
    const issues = issuesOf("capability-manifest", manifest("notes", { a__b: "read" }));
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.some((i) => JSON.stringify(i.path) === '["tools","risk","a__b"]')).toBe(true);
  });

  it("C-14 mcp__<id>__<key> of exactly 64 characters is accepted, 65 rejected with a custom issue", () => {
    const ok = "k".repeat(17);
    const long = "k".repeat(18);
    expect(`mcp__${LONG_SERVER_ID}__${ok}`).toHaveLength(64);
    expect(issuesOf("capability-manifest", manifest(LONG_SERVER_ID, { [ok]: "read" }))).toEqual([]);
    expect(issuesOf("capability-manifest", manifest(LONG_SERVER_ID, { [long]: "read" }))).toEqual([
      { code: "custom", path: ["tools", "risk", long] },
    ]);
  });

  it("server id is 1..48 characters and matches TOOL_ID", () => {
    expect(parses("capability-manifest", manifest("a".repeat(48), { k: "read" }))).toBe(true);
    expect(parses("capability-manifest", manifest("a".repeat(49), { k: "read" }))).toBe(false);
    expect(parses("capability-manifest", manifest("", { k: "read" }))).toBe(false);
    expect(parses("capability-manifest", manifest("bad__id", { k: "read" }))).toBe(false);
  });

  it("C-16 mcp-stdio requires a sha512 integrity pin", () => {
    const doc = validDoc("capability-manifest", "notes-stdio.json");
    expect(parses("capability-manifest", doc)).toBe(true);
    const { integrity: _omit, ...unpinned } = doc;
    expect(issuesOf("capability-manifest", unpinned)).toContainEqual({
      code: "invalid_type",
      path: ["integrity"],
    });
    expect(parses("capability-manifest", { ...doc, integrity: "sha512-" })).toBe(false);
    expect(parses("capability-manifest", { ...doc, integrity: "sha256-dGVzdA==" })).toBe(false);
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
  it.each(ENVELOPE_IDS)("%s has no caller-identity property at envelope or params level", (id) => {
    const names = envelopePropertyNames(id);
    expect(names).toContain("jsonrpc");
    const offenders = names.filter((n) =>
      n
        .toLowerCase()
        .split(/[_-]/)
        .some((t) => IDENTITY_TOKENS.has(t)),
    );
    expect(offenders).toEqual([]);
  });

  it("params of every kernel message are strict: a caller-identity field is rejected", () => {
    for (const id of ["ipc-request", "ipc-event"]) {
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
