/** The tool `solve` through the real Dispatch, so that mark and trust are real. */
import { describe, expect, spyOn, test } from "bun:test";
import nodeFs, * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger } from "@hn/log";
import type { LogEvent, ModelRouting, SolveRequest } from "@hn/spec-schema";
import { readFixtureJson, readRepoFile } from "@hn/testkit";
import { optionsOf } from "../../cli/index";
import { openNode } from "../../cli/node";
import { type Json, RUN, setup, stamp } from "../../harness/dispatch/setup.bun.test";
import { Memory, memoryProjector } from "../../harness/memory/index";
import { runProjector, Sessions } from "../../harness/sessions/index";
import { LaunchError } from "../../launcher/index";
import { applyChange, type ObjectChange, previewChange } from "../../registry/index";
import { nodeTools } from "./index";

const routing = RUN.routing as ModelRouting;
const LOCAL = {
  ...routing,
  jobs: { main_agent: { ...routing.jobs.main_agent, tier: "local", maxDataClass: "local_only" } },
} as ModelRouting;
const id = (k: number) => `01${String(k).padStart(24, "0")}`;
const args = (...keys: number[]) => ({
  engine: "schedule",
  start: "2026-03-02T09:00:00+01:00",
  end: "2026-03-02T17:00:00+01:00",
  tasks: keys.map((k) => ({ id: id(k), length_minutes: 30 })),
});
/** Every task one after the other from the start. */
const honest = (r: SolveRequest) => ({
  status: "solved",
  optimal: true,
  placed: r.tasks.map((t, n) => ({ id: t.id, start: n * 30, reasons: [] })),
  unplaced: [],
});

async function node(
  engine: (r: SolveRequest) => unknown = honest,
  limit: "local_only" | "pseudonymizable" = "local_only",
) {
  // Not a static import, so that each test fails on its own while the module is missing.
  const { Solver } = await import("../../harness/solver/index");
  let calls = 0;
  let plain!: ReturnType<typeof nodeTools>;
  const n = await setup(
    { egress: { routing: LOCAL } },
    {
      projectors: [memoryProjector, runProjector],
      dispatch: (all, on) => {
        const memory = new Memory({ ...on, stamp });
        const base = { memory, store: on.store, agent: () => undefined };
        const run = async (text: string) => {
          calls++;
          return JSON.stringify(await engine(JSON.parse(text)));
        };
        const tools = nodeTools({ ...base, solver: new Solver({ store: on.store, run }) });
        plain = nodeTools(base);
        return new Sessions({ ...on, stamp, dispatch: { ...all, tools } }).dispatch;
      },
    },
  );
  const granted = { tools: ["query", "solve"], dataClearance: limit };
  const { wire, handle, runId, params } = await n.running(granted, {
    tier: "local",
    briefTrusted: true,
  });
  const solve = (given: Json) => wire.call(handle, "solve", given);
  const put = (k: number, type: "task" | "transaction", extra: Json = {}) => {
    const body =
      type === "task"
        ? { kind: "task", title: "Synthetic task", status: "todo" }
        : { kind: "budget", amount: "-1.00", currency: "EUR", start: "2026-03-02T09:00:00+01:00" };
    const event = {
      ...stamp(),
      source: "test",
      kind: `${type}.created`,
      entity_ref: { type, id: id(k) },
      payload: body,
      provenance: { source: "testkit" },
      trust: "user",
      data_class: type === "task" ? "pseudonymizable" : "local_only",
      ...extra,
    };
    n.log.append([event as LogEvent]);
  };
  const record = () => n.dispatch.record(runId);
  const snapshot = () => [
    n.store.all("SELECT body FROM event WHERE body NOT LIKE '%\"run.%'").length,
    n.store.all("SELECT type, id, body FROM entity"),
  ];
  return { ...n, params, plain, solve, put, record, snapshot, calls: () => calls };
}

describe("solve", () => {
  test("C-14 it reaches agentd as its spec says, and only with a solver", async () => {
    const n = await node();
    const file = JSON.parse(readRepoFile("specs/dist/tool-args-solve.schema.json"));
    const sent = (n.params.tools as Json[]).find((t) => t.name === "solve");
    expect(sent).toMatchObject({ name: "solve", description: file.description });
    const { properties } = (sent as { input_schema: { properties: Json } }).input_schema;
    expect(Object.keys(properties)).toEqual(Object.keys(file.properties));
    expect(n.plain.has("solve")).toBe(false);
    expect(n.plain.has("query")).toBe(true);
  });

  test("C-04 the mark of the run rises to the class of the records, and nothing is written", async () => {
    const n = await node();
    n.put(1, "transaction");
    const before = n.snapshot();
    expect(n.record()?.mark).toBe("shareable");
    const result = await n.solve(args(1));
    expect(result).toMatchObject({
      status: "ok",
      content: { status: "plan", placed: [{ id: id(1) }] },
      taint: "local_only",
    });
    expect(n.record()).toMatchObject({ mark: "local_only", untrusted: false });
    expect(n.snapshot()).toEqual(before);
  });

  test("C-04 a hidden id and an unknown id give the same result", async () => {
    const n = await node(honest, "pseudonymizable");
    n.put(1, "transaction", { trust: "untrusted" });
    for (const k of [1, 9]) {
      expect(await n.solve(args(k))).toEqual({
        status: "failed",
        code: "invalid_args",
        content: { error: "not_found", id: id(k) },
        taint: "shareable",
      });
    }
    expect(n.record()).toMatchObject({ mark: "shareable", untrusted: false });
    expect(n.calls()).toBe(0);
  });

  test("C-19 an untrusted record marks the run", async () => {
    const n = await node();
    n.put(1, "task", { trust: "untrusted" });
    expect(await n.solve(args(1))).toMatchObject({ status: "ok" });
    expect(n.record()).toMatchObject({ mark: "pseudonymizable", untrusted: true });
  });

  test("arguments that break the spec are listed, and the engine is not called", async () => {
    const n = await node();
    const result = await n.solve({ ...args(1), end: "2026-03-02T08:00:00+01:00" });
    expect(result).toMatchObject({
      status: "failed",
      code: "invalid_args",
      content: { error: "invalid", issues: [{ path: "end", code: expect.any(String) }] },
    });
    expect(n.calls()).toBe(0);
  });

  const late = () => Promise.reject(new LaunchError("launcher.call_timeout", "synthetic"));
  test.each<[string, () => unknown, Json]>([
    ["a wrong plan", () => ({ status: "solved", optimal: true, placed: [], unplaced: [] }), {}],
    ["a limit", () => ({ status: "refused", code: "limit" }), { content: { error: "limit" } }],
    ["a late engine", late, { code: "timeout" }],
    ["no engine", () => Promise.reject(new Error("synthetic")), { code: "unavailable" }],
  ])("C-08 %s is a failure and never a plan", async (_name, engine, expected) => {
    const n = await node(engine);
    n.put(1, "task");
    const result = await n.solve(args(1));
    expect(result).toEqual({
      status: "failed",
      code: "tool_error",
      taint: "pseudonymizable",
      ...expected,
    } as never);
  });
});

test.each([
  ["with", true],
  ["without", false],
])("a node %s engined takes an agent that lists solve: %p", async (_name, isThere) => {
  const dataDir = fs.mkdtempSync(join(tmpdir(), "hn-solve-"));
  const nothing = () => Promise.reject(new Error("nothing starts here"));
  const node = await openNode({
    dataDir,
    log: createLogger({ sink: () => {}, now: () => 0 }),
    keys: { newKey: "file", credentials: [] },
    launch: nothing,
    ...(isThere && { solve: nothing }),
  });
  try {
    const worker = readFixtureJson<Json>("agent-definition/v0/valid/plain-text-worker.json");
    const body = { ...worker, tools: ["solve"] };
    const change = { action: "add", kind: "agent", id: "planner", version: "1.0.0", body };
    const add = () => {
      const { change_hash } = previewChange(node.registry, change as ObjectChange);
      applyChange(node.registry, change as ObjectChange, change_hash);
    };
    if (isThere) add();
    else expect(add).toThrow();
    expect(node.registry.inForce("agent").some(({ object }) => object.id === "planner")).toBe(
      isThere,
    );
  } finally {
    await node.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

// Windows has no hn-jail yet, and the launcher passes descriptors that it does not have.
test.skipIf(process.platform === "win32")(
  "C-06 C-07 hostd starts HN_ENGINED_BIN through HN_JAIL_BIN, and a jail that refuses is a failure",
  async () => {
    const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "hn-solve-jail-")));
    const path = (name: string) => join(root, name);
    for (const name of ["data", "cgroup"]) fs.mkdirSync(path(name));
    const statfs = spyOn(nodeFs, "statfsSync"); // "it is a cgroup v2"
    statfs.mockReturnValue({ type: 0x63677270 } as unknown as fs.StatsFs);
    const refused = '{"status":"refused","code":"synthetic","reason":"a synthetic reason"}';
    const said: string[] = [];
    /** Writes a jail that reports this status, and then answers with what it was asked. */
    const solve = (status: string) => {
      fs.writeFileSync(path("status"), `${status}\n`);
      const script = [
        "#!/bin/sh",
        `echo "$2 $3" > "${path("seen")}"`,
        `cat "${path("status")}" >&3`,
        "exec 3>&-",
        "exec cat",
      ];
      fs.writeFileSync(path("jail"), script.join("\n"), { mode: 0o755 });
      const env = {
        HN_DATA_DIR: path("data"),
        HN_JAIL_BIN: path("jail"),
        HN_ENGINED_BIN: path("engined"),
        HN_CGROUP: path("cgroup"),
      };
      const io = { env, out: () => {}, err: (line: string) => void said.push(line) };
      const signal = new AbortController().signal;
      return optionsOf({ ...io, stop: signal }).solve?.("synthetic request", signal);
    };
    try {
      expect(await solve('{"status":"started"}')).toBe("synthetic request");
      expect(fs.readFileSync(path("seen"), "utf8")).toBe(`engined ${path("engined")}\n`);
      expect(said).toEqual([]);
      const error = await solve(refused)?.catch((e: unknown) => e);
      expect(error).toMatchObject({ code: "launcher.refused" });
      expect(said).toEqual(["a synthetic reason"]);
    } finally {
      statfs.mockRestore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
);
