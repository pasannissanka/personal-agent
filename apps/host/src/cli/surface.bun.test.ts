// A client reads a surface from a hostd in this process, over the real endpoint.
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger } from "@hn/log";
import type { LogEvent } from "@hn/spec-schema";
import { createRng, FakeClock, ulid } from "@hn/testkit";
import { installPack } from "../registry/core-pack";
import { contentHash } from "../registry/index";
import { connectLocal, listenLocal } from "../transport/index";
import { HOST_VERSION, localHandler } from "./local";
import { openNode } from "./node";

const CANARY = "zzcanaryqqqqqqqq";
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const clean of cleanups.splice(0).reverse()) await clean();
});

const made = (kind: "query" | "surface", id: string, body: object, version = "1.0.0") => {
  const claim = { kind, id, version, author: "vendor", pack: "core", body } as const;
  return { ...claim, state: "draft", content_hash: contentHash(claim) } as const;
};
const QUERY = { type: "task", rows: { fields: ["title"], limit: 500 } };
/** One list for each name, all of the same query. */
const surface = (names: readonly string[]) => ({
  catalog: "homenode.core@1",
  title: "Today",
  root: "all",
  components: [
    { component: "Stack", id: "all", children: names },
    ...names.flatMap((name) => [
      {
        component: "List",
        id: name,
        rows: { path: `/${name}/rows` },
        item: `${name}-row`,
        max_rows: 1,
        empty: "None",
      },
      { component: "Text", id: `${name}-row`, text: { path: "/title" } },
    ]),
  ],
  queries: Object.fromEntries(names.map((name) => [name, { query: "tasks" }])),
});

async function serve(names: readonly string[]) {
  const dataDir = mkdtempSync(join(tmpdir(), "hn-surface-"));
  cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const said: string[] = [];
  const log = createLogger({ sink: (line) => void said.push(line), now: () => 0 });
  let launched = 0;
  const node = await openNode({
    dataDir,
    log,
    keys: { newKey: "file", credentials: [] },
    launch: async () => {
      launched++;
      throw new Error("nothing starts in this test");
    },
  });
  cleanups.push(() => node.close());
  installPack(node.registry, [
    made("query", "tasks", QUERY),
    made("surface", "today", surface(names)),
  ]);
  const handle = localHandler(node, new AbortController().signal, () => {});
  const endpoint = await listenLocal({ dataDir, hostVersion: HOST_VERSION, log, handle });
  cleanups.push(() => endpoint.close());
  const client = await connectLocal({ dataDir, onEvent: () => {} });
  cleanups.push(() => client.close());

  const [clock, rng] = [new FakeClock(), createRng("surface")];
  const put = (title: string) => {
    clock.advance(1000);
    const id = ulid(rng, clock);
    const event: LogEvent = {
      id,
      clock: { physical: clock.now(), logical: 0, node: "node-test" },
      source: "test",
      kind: "task.created",
      entity_ref: { type: "task", id },
      payload: { kind: "task", title, status: "todo" },
      provenance: { source: "test" },
      trust: "user",
      data_class: "local_only",
    };
    node.log.append([event]);
  };
  const read = () => client.request("surface.read", { id: "today" });
  return { node, said, put, read, launched: () => launched };
}

test("ADR-0010 C-26 a client reads a surface; no agent starts, and the log has nothing of it", async () => {
  const { said, put, read, launched } = await serve(["tasks"]);
  put(CANARY);
  expect(await read()).toEqual({
    status: "surface",
    id: "today",
    version: "1.0.0",
    body: surface(["tasks"]),
    results: {
      tasks: {
        data: { rows: [{ title: CANARY }] },
        data_class: "local_only",
        as_of: expect.any(String),
      },
    },
  });
  expect(launched()).toBe(0);
  expect(said.join("\n")).not.toContain(CANARY);
}, 30_000);

test("C-26 a surface that no longer fits its query is an internal error without content", async () => {
  const { node, said, put, read } = await serve(["tasks"]);
  put(CANARY);
  const other = { type: "task", where: [{ field: "title", op: "eq", value: CANARY }] };
  const count = made("query", "tasks", { ...other, totals: { n: { op: "count" } } }, "1.1.0");
  const ref = node.registry.submit(count, "vendor");
  for (const to of ["validated", "shadow", "active"] as const) {
    node.registry.changeState(ref, to, "system");
  }
  const failed = await read().then(
    () => undefined,
    (error: Error) => error,
  );
  expect(failed).toBeInstanceOf(Error);
  expect(String(failed)).not.toContain(CANARY);
  expect(said.join("\n")).toContain("local.handler_failed");
  expect(said.join("\n")).not.toContain(CANARY);
}, 30_000);

test("results that do not fit into one message are refused, and the client stays connected", async () => {
  const { put, read } = await serve(Array.from({ length: 32 }, (_, n) => `q${n}`));
  for (let i = 0; i < 500; i++) put("t".repeat(200));
  const refusal = { status: "refused", code: "too_large" } as const;
  expect(await read()).toEqual(refusal);
  expect(await read()).toEqual(refusal);
}, 30_000);
