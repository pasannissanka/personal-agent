import { listFixtures, readFixtureJson } from "@hn/testkit";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  DATA_CLASS_KEY,
  IpcAgentEvent,
  IpcAgentRequest,
  IpcHostEvent,
  IpcHostRequest,
  LOCAL_SINCE,
  LOCAL_VERSION,
  LocalEvent,
  LocalRequest,
  LocalResponse,
  RegistryKind,
  specs,
} from "./index";

// WS01-P2-01: frames between a local client (CLI, tray, desktop UI) and hostd.

const IDS = ["local-request", "local-event", "local-response"] as const;
type Id = (typeof IDS)[number];
type Doc = Record<string, unknown>;
type Frame = Doc & { method?: string; params: Doc; result: Doc };

const spec = (id: string): z.ZodType => {
  const schema = specs[id];
  if (!schema) throw new Error(`specs has no ${JSON.stringify(id)}`);
  return schema;
};
const files = (dir: string) =>
  listFixtures(dir).filter((f) => f.endsWith(".json") && !f.endsWith(".expect.json"));
const cases = (id: Id, kind: "valid" | "invalid") =>
  files(`${id}/v1/${kind}`).map((file) => [`${id}/v1/${kind}/${file}`, id] as const);
const valid = (id: Id, file: string) => readFixtureJson<Frame>(`${id}/v1/valid/${file}.json`);
const ok = (id: Id, doc: unknown) => spec(id).safeParse(doc).success;
/** The named valid fixture with `patch` applied to params or result. */
const patched = (id: Id, file: string, patch: Doc) => {
  const doc = valid(id, file);
  const key = id === "local-response" ? "result" : "params";
  return { ...doc, [key]: { ...doc[key], ...patch } };
};
/** Every [property name, schema] pair anywhere in an emitted JSON Schema. */
const properties = (s: unknown): [string, Doc][] => {
  if (typeof s !== "object" || s === null) return [];
  const own = Object.entries((s as { properties?: Record<string, Doc> }).properties ?? {}) as [
    string,
    Doc,
  ][];
  return [...own, ...Object.values(s).flatMap(properties)];
};
const emitted = (id: Id) => properties(z.toJSONSchema(spec(id), { target: "draft-2020-12" }));

describe("local client contract fixtures", () => {
  it.each([...IDS.flatMap((id) => cases(id, "valid"))])("accepts %s", (path, id) => {
    expect(spec(id).safeParse(readFixtureJson(path)).error?.issues ?? []).toEqual([]);
  });

  it.each([...IDS.flatMap((id) => cases(id, "invalid"))])("rejects %s", (path, id) => {
    const want = readFixtureJson<Doc>(path.replace(/\.json$/, ".expect.json"));
    const issues = spec(id).safeParse(readFixtureJson(path)).error?.issues ?? [];
    expect(issues.map((i) => ({ code: i.code, path: i.path }))).toContainEqual(want);
  });

  it.each([
    [
      "local-request",
      "method",
      "hello ask run.cancel approval.list approval.decide memory.list memory.promote memory.discard question.list question.answer object.list object.preview object.apply conversation.list conversation.read conversation.delete surface.read setup.read setup.preview setup.apply status stop",
    ],
    ["local-event", "method", "run.progress run.paused run.asked run.ended"],
    [
      "local-response",
      "status",
      "welcome unsupported_version started approvals memory questions objects conversations conversation surface change setup setup_change setup_applied host ack refused",
    ],
  ] as const)("%s has a valid fixture for every %s", (id, key, list) => {
    const seen = files(`${id}/v1/valid`).map((f) => {
      const doc = readFixtureJson<Frame>(`${id}/v1/valid/${f}`);
      return key === "method" ? doc.method : doc.result.status;
    });
    expect([...new Set(seen)].sort()).toEqual(list.split(" ").sort());
  });

  it("specs maps the three ids to the exports, and the version is 1.4", () => {
    expect(LocalRequest).toBeDefined();
    expect(LocalEvent).toBeDefined();
    expect(LocalResponse).toBeDefined();
    expect(IDS.map((id) => specs[id])).toEqual([LocalRequest, LocalEvent, LocalResponse]);
    expect(LOCAL_VERSION).toEqual({ major: 1, minor: 4 });
  });

  it("a hello of another major parses and hostd can refuse it in a typed way", () => {
    expect(valid("local-request", "hello-other-major").params.version).toMatchObject({ major: 2 });
    expect(ok("local-request", valid("local-request", "hello-other-major"))).toBe(true);
    const refusal = valid("local-response", "unsupported-version");
    expect(refusal.result).toMatchObject({ status: "unsupported_version", version: { major: 1 } });
    expect(ok("local-response", refusal)).toBe(true);
  });
});

describe("local client contract rules", () => {
  it("C-13 one approval per request: a list or `all` is refused", () => {
    const id = valid("local-request", "approval-decide").params.approval_id;
    for (const approval_id of [[id], "all", "*"]) {
      expect(
        ok("local-request", patched("local-request", "approval-decide", { approval_id })),
      ).toBe(false);
    }
    expect(
      ok("local-request", patched("local-request", "approval-decide", { approval_ids: [id] })),
    ).toBe(false);
  });

  it("C-13 an approval item cannot have risk money", () => {
    const [item] = valid("local-response", "approvals").result.items as Doc[];
    for (const [risk, want] of [
      ["read", true],
      ["draft", true],
      ["irreversible", true],
      ["money", false],
    ] as const) {
      const doc = patched("local-response", "approvals", { items: [{ ...item, risk }] });
      expect({ risk, ok: ok("local-response", doc) }).toEqual({ risk, ok: want });
    }
  });

  it("C-19 ask without `typed`, or with a non-boolean one, is refused", () => {
    expect(ok("local-request", valid("local-request", "ask"))).toBe(true);
    for (const typed of [undefined, "true", 1]) {
      expect(ok("local-request", patched("local-request", "ask", { typed }))).toBe(false);
    }
  });

  it("C-19 an answer says whether the user typed it, and a choice carries no text", () => {
    const text = { kind: "text", text: "Late" };
    for (const [answer, want] of [
      [{ ...text, typed: false }, true],
      [text, false],
      [{ kind: "choice", index: 0 }, true],
      [{ kind: "choice", index: 0, typed: true }, false],
      [{ kind: "choice", index: 8 }, false],
    ] as const) {
      const doc = patched("local-request", "question-answer-text", { answer });
      expect({ answer, ok: ok("local-request", doc) }).toEqual({ answer, ok: want });
    }
  });

  it("C-04 C-19 an answer states its data class, and that a model wrote it", () => {
    const [turn] = valid("local-response", "conversation").result.items as Doc[];
    const answer = { text: "A synthetic answer.", data_class: "local_only", written_by: "model" };
    for (const [patch, want] of [
      [{}, true],
      [{ data_class: "shareable" }, true],
      [{ data_class: undefined }, false],
      [{ written_by: undefined }, false],
      [{ written_by: "user" }, false],
    ] as const) {
      const end = { outcome: "completed", answer: { ...answer, ...patch } };
      const doc = patched("local-response", "conversation", { items: [{ ...turn, end }] });
      expect({ patch, ok: ok("local-response", doc) }).toEqual({ patch, ok: want });
    }
    // Null while the run goes on, but never left out.
    for (const [end, want] of [
      [null, true],
      [undefined, false],
    ] as const) {
      const doc = patched("local-response", "conversation", { items: [{ ...turn, end }] });
      expect({ end, ok: ok("local-response", doc) }).toEqual({ end, ok: want });
    }
  });

  it("C-12 a client changes only permissions and agents, and cannot say who made them", () => {
    const { change } = valid("local-request", "object-preview-add").params as { change: Doc };
    const allowed = RegistryKind.options.filter((kind) =>
      ok(
        "local-request",
        patched("local-request", "object-preview-add", { change: { ...change, kind } }),
      ),
    );
    expect(allowed.sort()).toEqual(["agent", "permission"]);
    for (const claim of [{ author: "vendor" }, { state: "active" }, { pack: "core" }]) {
      const doc = patched("local-request", "object-preview-add", {
        change: { ...change, ...claim },
      });
      expect(ok("local-request", doc)).toBe(false);
    }
  });

  it("ADR-0010 a client names a surface, and can send neither a surface nor a query", () => {
    for (const more of [{ body: {} }, { queries: {} }, { query: "open-tasks" }, { args: {} }]) {
      expect(ok("local-request", patched("local-request", "surface-read", more))).toBe(false);
    }
  });

  it("C-04 every result of a surface has a data class and a time", () => {
    const { tasks } = valid("local-response", "surface").result.results as { tasks: Doc };
    for (const [patch, want] of [
      [{}, true],
      [{ data_class: "local_only" }, true],
      [{ data_class: undefined }, false],
      [{ data_class: "public" }, false],
      [{ as_of: undefined }, false],
    ] as const) {
      const results = { tasks: { ...tasks, ...patch } };
      const doc = patched("local-response", "surface", { results });
      expect({ patch, ok: ok("local-response", doc) }).toEqual({ patch, ok: want });
    }
  });

  it("C-21 only `setup.apply` can carry a key, and no answer or event has a place for one", () => {
    const secret = (id: Id) => emitted(id).filter(([, s]) => s.writeOnly === true);
    expect(secret("local-request").map(([name]) => name)).toEqual(["key"]);
    expect(secret("local-response")).toEqual([]);
    expect(secret("local-event")).toEqual([]);
    // `key` of `welcome` is the one of the endpoint, `key_stored` a yes or no.
    const named = [...emitted("local-response"), ...emitted("local-event")].filter(([name]) =>
      /key|secret|token/i.test(name),
    );
    expect(named.map(([name, s]) => [name, s.type])).toEqual([
      ["key", "string"],
      ["key_stored", "boolean"],
      ["deletes_key", "boolean"],
    ]);
    const key = "synthetic-key-not-real";
    for (const file of ["setup-read", "setup-preview", "status"]) {
      expect(ok("local-request", patched("local-request", file, { key }))).toBe(false);
    }
    for (const file of files("local-response/v1/valid")) {
      const doc = valid("local-response", file.replace(/\.json$/, ""));
      if (doc.result.status === "welcome") continue;
      expect(ok("local-response", { ...doc, result: { ...doc.result, key } })).toBe(false);
    }
  });

  it("C-21 a key is up to 4096 signs without a space", () => {
    for (const [key, want] of [
      ["a".repeat(4096), true],
      ["a".repeat(4097), false],
      ["two words", false],
      ["line\n", false],
    ] as const) {
      const doc = patched("local-request", "setup-apply-new-key", { key });
      expect({ length: key.length, ok: ok("local-request", doc) }).toEqual({
        length: key.length,
        ok: want,
      });
    }
  });

  it("C-04 a client cannot say which data a tier gets, and hostd says it for each address", () => {
    const { change } = valid("local-request", "setup-preview").params as { change: Doc };
    for (const claim of [{ tiers: {} }, { jobs: {} }, { max_data_class: "local_only" }]) {
      const doc = patched("local-request", "setup-preview", { change: { ...change, ...claim } });
      expect(ok("local-request", doc)).toBe(false);
    }
    const { after } = valid("local-response", "setup-change").result as { after: Doc };
    for (const [tier, data_class, want] of [
      [0, "local_only", true],
      [1, "shareable", true],
      [1, "local_only", false],
      [1, undefined, false],
    ] as const) {
      const one = (after.tiers as Doc[])[tier] as Doc & { to: Doc };
      const tiers = [{ ...one, to: { ...one.to, data_class } }];
      const doc = patched("local-response", "setup-change", { after: { ...after, tiers } });
      expect({ tier, data_class, ok: ok("local-response", doc) }).toEqual({
        tier,
        data_class,
        ok: want,
      });
    }
  });

  it("LOCAL_SINCE names only what exists, and nothing newer than LOCAL_VERSION", () => {
    const names = ["local-request", "local-event"].flatMap((id) =>
      files(`${id}/v1/valid`).map((f) => readFixtureJson<Frame>(`${id}/v1/valid/${f}`).method),
    );
    // Fields, as `<method or status>.<field>`.
    const fields = [
      "host.budget",
      "ask.conversation_id",
      "started.conversation_id",
      "started.earlier_withheld",
      "host.setup_changed_at",
    ];
    expect(LOCAL_SINCE).toMatchObject({
      "conversation.list": 2,
      "conversation.read": 2,
      "conversation.delete": 2,
      "ask.conversation_id": 2,
      "started.conversation_id": 2,
      "surface.read": 3,
      "started.earlier_withheld": 3,
      "setup.read": 4,
      "setup.preview": 4,
      "setup.apply": 4,
      "host.setup_changed_at": 4,
    });
    for (const [name, minor] of Object.entries(LOCAL_SINCE)) {
      expect([...fields, ...names]).toContain(name);
      expect(minor).toBeLessThanOrEqual(LOCAL_VERSION.minor);
    }
  });

  it.each([
    ["ipc-host-request", IpcHostRequest, 2],
    ["ipc-agent-request", IpcAgentRequest, 1],
    ["ipc-host-event", IpcHostEvent, 0],
    ["ipc-agent-event", IpcAgentEvent, 0],
  ] as const)("C-09 no local request or event is an %s frame, nor the reverse", (dir, ipc, v) => {
    const local = (["local-request", "local-event"] as const).flatMap((id) =>
      files(`${id}/v1/valid`).map((f) => readFixtureJson(`${id}/v1/valid/${f}`)),
    );
    const frames = files(`${dir}/v${v}/valid`).map((f) =>
      readFixtureJson(`${dir}/v${v}/valid/${f}`),
    );
    expect(local.length * frames.length).toBeGreaterThan(0);
    expect(local.filter((doc) => ipc.safeParse(doc).success)).toEqual([]);
    for (const id of ["local-request", "local-event"] as const) {
      expect(frames.filter((doc) => ok(id, doc))).toEqual([]);
    }
  });

  it.each(IDS)("C-09 %s has no handle or caller-identity property", (id) => {
    const names = emitted(id).map(([name]) => name);
    expect(names).toContain("jsonrpc");
    expect(names.filter((n) => /(^|_)(handle|caller|pid|uid|peer)(_|$)/.test(n))).toEqual([]);
  });

  it.each([
    ["local-request", ["body", "body", "text", "text"]],
    ["local-event", ["text"]],
    [
      "local-response",
      [
        "args",
        "body",
        "body",
        "choices",
        "data",
        "first_question",
        "reason",
        "text",
        "text",
        "text",
        "text",
        "text",
      ],
    ],
  ] as const)("C-04 %s user content is local_only: %j", (id, names) => {
    const found = emitted(id).filter(([n]) => (names as readonly string[]).includes(n));
    expect(found.map(([n]) => n).sort()).toEqual(names);
    expect(found.map(([, s]) => s[DATA_CLASS_KEY])).toEqual(names.map(() => "local_only"));
  });

  it("bounds: ask.text, ids, versions, approvals and failure codes", () => {
    const check = (id: Id, file: string, patch: Doc, want: boolean) =>
      expect(ok(id, patched(id, file, patch))).toBe(want);
    for (const [n, want] of [
      [65536, true],
      [65537, false],
    ] as const) {
      check("local-request", "ask", { text: "a".repeat(n) }, want);
    }
    for (const bad of [-1, 1.5]) {
      expect(ok("local-request", { ...valid("local-request", "hello"), id: bad })).toBe(false);
      check("local-request", "hello", { version: { major: bad, minor: 0 } }, false);
      check("local-request", "hello", { version: { major: 1, minor: bad } }, false);
    }
    check("local-event", "run-paused", { approvals: [] }, false);
    for (const [n, want] of [
      [64, true],
      [65, false],
    ] as const) {
      const end = { outcome: "failed", code: "A".repeat(n) };
      check("local-event", "run-ended-failed", { end }, want);
    }
  });
});
