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
      "hello ask run.cancel approval.list approval.decide memory.list memory.promote memory.discard question.list question.answer object.list object.preview object.apply conversation.list conversation.read conversation.delete surface.read setup.read setup.preview setup.apply connector.list connector.preview connector.apply connector.remove connector.sign_in connector.sign_in_wait status stop",
    ],
    ["local-event", "method", "run.progress run.paused run.asked run.ended"],
    [
      "local-response",
      "status",
      "welcome unsupported_version started approvals memory questions objects conversations conversation surface change setup setup_change setup_applied connectors connector_change sign_in sign_in_ended host ack refused",
    ],
  ] as const)("%s has a valid fixture for every %s", (id, key, list) => {
    const seen = files(`${id}/v1/valid`).map((f) => {
      const doc = readFixtureJson<Frame>(`${id}/v1/valid/${f}`);
      return key === "method" ? doc.method : doc.result.status;
    });
    expect([...new Set(seen)].sort()).toEqual(list.split(" ").sort());
  });

  it("specs maps the three ids to the exports, and the version is 1.5", () => {
    expect(LocalRequest).toBeDefined();
    expect(LocalEvent).toBeDefined();
    expect(LocalResponse).toBeDefined();
    expect(IDS.map((id) => specs[id])).toEqual([LocalRequest, LocalEvent, LocalResponse]);
    expect(LOCAL_VERSION).toEqual({ major: 1, minor: 5 });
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

  it("C-21 only requests carry a secret, and no answer or event has a place for one", () => {
    const secret = (id: Id) => emitted(id).filter(([, s]) => s.writeOnly === true);
    // The provider's key, the secrets of a local server for a preview and an apply, and a client secret.
    expect(secret("local-request").map(([name]) => name)).toEqual([
      "key",
      "value",
      "value",
      "secret",
    ]);
    expect(secret("local-response")).toEqual([]);
    expect(secret("local-event")).toEqual([]);
    // `key` of `welcome` is the one of the endpoint, `key_stored` a yes or no. `secrets` of a server are names.
    const named = [...emitted("local-response"), ...emitted("local-event")].filter(([name]) =>
      /key|secret|token/i.test(name),
    );
    expect(named.map(([name, s]) => [name, s.type])).toEqual([
      ["key", "string"],
      ["key_stored", "boolean"],
      ["deletes_key", "boolean"],
      ["secrets", "array"],
      ["replaces_secrets", "boolean"],
      ["secrets", "array"],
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

  /** Each connector answer fixture, by its name. */
  const connectorAnswers = () =>
    files("local-response/v1/valid")
      .map((f) => valid("local-response", f.replace(/\.json$/, "")))
      .filter((doc) =>
        /^(connectors|connector_change|sign_in|sign_in_ended)$/.test(doc.result.status as string),
      );
  /** One copy of `value` for each object in it, with `more` added to that object. A JSON Schema can hold anything. */
  const widened = (value: unknown, more: Doc): unknown[] => {
    if (typeof value !== "object" || value === null) return [];
    const inside = Object.entries(value).flatMap(([key, item]) =>
      key === "input_schema"
        ? []
        : widened(item, more).map((wide) =>
            Array.isArray(value)
              ? value.map((old, i) => (String(i) === key ? wide : old))
              : { ...value, [key]: wide },
          ),
    );
    // An object that has such a field already is not widened: that would only change its value.
    const isNew = !Array.isArray(value) && Object.keys(more).every((key) => !(key in value));
    return isNew ? [{ ...value, ...more }, ...inside] : inside;
  };

  it.each(["secret", "token", "client_secret", "access_token", "value"])(
    "C-21 no object of a connector answer takes a `%s` field",
    (name) => {
      const answers = connectorAnswers();
      expect(answers.length).toBeGreaterThan(5);
      for (const doc of answers) {
        const all = widened(doc.result, { [name]: "synthetic-token-not-real" });
        expect(all.length).toBeGreaterThan(0);
        for (const result of all) expect(ok("local-response", { ...doc, result })).toBe(false);
      }
    },
  );

  it("C-29 the words of a server stand only in `server_words`, marked as the server's", () => {
    for (const doc of connectorAnswers()) {
      for (const result of widened(doc.result, { description: "Synthetic words." })) {
        expect(ok("local-response", { ...doc, result })).toBe(false);
      }
    }
    // Every string that is no fixed value, by its property name. A pattern alone does not make one harmless.
    const strings = (schema: unknown, name = ""): string[] => {
      if (typeof schema !== "object" || schema === null) return [];
      const s = schema as Doc & { properties?: Doc; items?: unknown };
      if (s.type === "string" && !("enum" in s) && !("const" in s)) return [name];
      if (s.type === "object" && "additionalProperties" in s && s.additionalProperties !== false)
        return [name];
      return [
        ...Object.entries(s.properties ?? {}).flatMap(([key, item]) => strings(item, key)),
        ...strings(s.items, name),
        ...[s.anyOf, s.oneOf].flatMap((all) =>
          Array.isArray(all) ? all.flatMap((item) => strings(item, name)) : [],
        ),
      ];
    };
    const { properties: top } = z.toJSONSchema(LocalResponse) as unknown as {
      properties: { result: { oneOf: { properties: { status: Doc } }[] } };
    };
    const variants = top.result.oneOf.filter((v) =>
      ["connectors", "connector_change", "sign_in", "sign_in_ended"].includes(
        v.properties.status.const as string,
      ),
    );
    expect(variants).toHaveLength(4);
    const byHost = "change_hash ends_at integrity ref replaces sign_in_id";
    // The user's own setup, choices and sign-in.
    const byUser = "client_id command fields files hosts id model provider scopes secrets";
    // The names of tools, and `url`: that of a server is the user's, that of a sign-in comes from the server.
    const byServer = "gone name url";
    const marked = "description input_schema";
    expect([...new Set(variants.flatMap((v) => strings(v)))].sort()).toEqual(
      [byHost, byUser, byServer, marked].join(" ").split(" ").sort(),
    );
  });

  /** Signs that no address of a connector takes, and a user before the host. */
  const badAddresses = [
    ...["\u0000", "\u0007", "\u001b", "\u007f", "\n", "\t", " ", "\\", '"', "'", "`", "$(x)", "|"],
    ...[";", "<", ">", "#", "\u00e9"],
  ]
    .map((sign) => `https://mcp.example.com/a${sign}b`)
    .concat(
      "https://user@mcp.example.com/mcp",
      "https://user:synthetic@mcp.example.com/mcp",
      "https://-mcp.example.com/mcp",
      "https://.example.com/mcp",
      "https://mcp.example.com:0/mcp",
      "https://mcp.example.com\\@other.example.com/",
      "http://mcp.example.com/mcp",
    );

  it("C-29 the address of a connector and of a sign-in has no sign for a shell and no user", () => {
    const { change } = valid("local-request", "connector-preview-http").params as { change: Doc };
    const [item] = valid("local-response", "connectors").result.items as (Doc & {
      connector: Doc;
    })[];
    /** Every place for the address of a server, with `url` in it. */
    const server = (url: string) => {
      const at = { kind: "mcp-http", url };
      const connector = { ...item?.connector, server: at };
      return [
        ok(
          "local-request",
          patched("local-request", "connector-preview-http", { change: { ...change, server: at } }),
        ),
        ok("local-request", patched("local-request", "connector-sign-in", { url })),
        ok(
          "local-response",
          patched("local-response", "connectors", { items: [{ ...item, connector }] }),
        ),
      ];
    };
    const signIn = (url: string) =>
      ok("local-response", patched("local-response", "sign-in", { url }));
    for (const url of badAddresses) {
      expect({ url, ok: [...server(url), signIn(url)] }).toEqual({
        url,
        ok: [false, false, false, false],
      });
      const query = url.replace("/a", "/a?q=");
      if (query !== url)
        expect({ url: query, ok: signIn(query) }).toEqual({ url: query, ok: false });
    }
    const fine = "https://mcp.example.com:8443/a-b_c.d~e%20f:g@h+i,j=k/";
    expect(server(fine)).toEqual([true, true, true]);
    expect(signIn(`${fine}?a=1&b=%2F?c`)).toBe(true);
    // Only the address of a sign-in has a query.
    expect(server(`${fine}?a=1`)).toEqual([false, false, false]);
  });

  it("C-16 `new_files` is only true, and only for an approve", () => {
    const { change } = valid("local-request", "connector-preview-approve").params as {
      change: Doc;
    };
    const { change: add } = valid("local-request", "connector-preview-stdio").params as {
      change: Doc;
    };
    for (const [of, new_files, want] of [
      [change, true, true],
      [change, false, false],
      [change, "true", false],
      [change, 1, false],
      [add, true, false],
    ] as const) {
      const doc = patched("local-request", "connector-preview-approve", {
        change: { ...of, new_files },
      });
      expect({ new_files, ok: ok("local-request", doc) }).toEqual({ new_files, ok: want });
    }
  });

  it("C-16 a connector is active, or suspended for its tools or its files", () => {
    const [item] = valid("local-response", "connectors").result.items as Doc[];
    for (const [state, want] of [
      ["active", true],
      ["tools_changed", true],
      ["files_changed", true],
      ["suspended", false],
    ] as const) {
      const doc = patched("local-response", "connectors", { items: [{ ...item, state }] });
      expect({ state, ok: ok("local-response", doc) }).toEqual({ state, ok: want });
    }
  });

  it("C-04 a connector states both data classes, and neither has a default", () => {
    const { change } = valid("local-request", "connector-preview-http").params as { change: Doc };
    for (const name of ["data_in", "data_out"]) {
      const doc = patched("local-request", "connector-preview-http", {
        change: { ...change, [name]: undefined },
      });
      expect(ok("local-request", doc)).toBe(false);
    }
    const schema = JSON.stringify(
      emitted("local-request").filter(([name]) => /^data_(in|out)$/.test(name)),
    );
    expect(schema).not.toContain('"default"');
  });

  it("C-13 one connector for each apply and remove", () => {
    const { ref } = valid("local-request", "connector-remove").params;
    for (const patch of [{ ref: [ref] }, { ref: "all" }, { refs: [ref] }]) {
      expect(ok("local-request", patched("local-request", "connector-remove", patch))).toBe(false);
    }
    const { change } = valid("local-request", "connector-apply-add").params;
    for (const patch of [{ change: [change] }, { changes: [change] }]) {
      expect(ok("local-request", patched("local-request", "connector-apply-add", patch))).toBe(
        false,
      );
    }
  });

  it("C-16 a client cannot say who made a connector, how it runs or what it is pinned to", () => {
    const { change } = valid("local-request", "connector-preview-stdio").params as {
      change: Doc & { server: Doc };
    };
    for (const name of ["author", "pinned", "integrity", "sandbox", "limits", "fs", "network"]) {
      for (const wide of [
        { ...change, [name]: "synthetic" },
        { ...change, server: { ...change.server, [name]: "synthetic" } },
      ]) {
        const doc = patched("local-request", "connector-preview-stdio", { change: wide });
        expect({ name, ok: ok("local-request", doc) }).toEqual({ name, ok: false });
      }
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
    // A field of each item of a list, as `<status>.items.<field>`.
    const { properties: top } = z.toJSONSchema(LocalResponse) as unknown as {
      properties: { result: { oneOf: { properties: Doc & { status: Doc; items?: Doc } }[] } };
    };
    const inItems = top.result.oneOf.flatMap(({ properties: p }) =>
      Object.keys((p.items as { items?: { properties?: Doc } })?.items?.properties ?? {}).map(
        (key) => `${p.status.const}.items.${key}`,
      ),
    );
    const nested = Object.keys(LOCAL_SINCE).filter((name) => name.includes(".items."));
    expect(nested).toEqual(["approvals.items.conversation_id", "questions.items.conversation_id"]);
    for (const name of nested) expect(inItems).toContain(name);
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
      "connector.list": 5,
      "connector.preview": 5,
      "connector.apply": 5,
      "connector.remove": 5,
      "connector.sign_in": 5,
      "connector.sign_in_wait": 5,
      "approvals.items.conversation_id": 5,
      "questions.items.conversation_id": 5,
    });
    for (const [name, minor] of Object.entries(LOCAL_SINCE)) {
      expect([...fields, ...nested, ...names]).toContain(name);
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
