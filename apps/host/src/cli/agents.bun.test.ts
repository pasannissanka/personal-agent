// `hn agents` through a running hostd.
import { afterEach, expect, test } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFixtureJson } from "@hn/testkit";
import { runCli } from "./index";
import { makeChange, type Preview } from "./objects";
import { cleanUp, running } from "./running.bun.test";

afterEach(cleanUp);
const WORKER = readFixtureJson<object>("agent-definition/v0/valid/plain-text-worker.json");

async function setup() {
  const n = await running();
  /** Writes the file of an agent, as the pack codec makes it, and adds it. */
  const add = (over: object = {}, body: object = {}, answer: string | undefined = "y") => {
    const file = join(n.dataDir, "agent.json");
    const object = { kind: "agent", id: "shorten", version: "1.0.0", author: "vendor", ...over };
    fs.writeFileSync(file, JSON.stringify({ ...object, body: { ...WORKER, ...body } }));
    return n.hn(["agents", "add", file], answer);
  };
  return { ...n, add, list: async () => (await n.hn(["agents"])).out };
}

test("hn agents adds, lists, replaces and removes an agent, and asks each time", async () => {
  const { hn, add, list } = await setup();
  expect(await list()).toMatch(/^coordinator \S+ \(from vendor\)$/m);
  expect(await list()).not.toContain("shorten");

  const no = await add({}, {}, "");
  expect(no.code).toBe(1);
  expect(no.asked).toHaveLength(1);
  expect(await list()).not.toContain("shorten");

  const added = await add();
  expect(added).toMatchObject({ code: 0, out: "The agent is in force." });
  for (const line of [
    "    Shorten the text you get.",
    "  tools: none",
    "  may see data up to: shareable",
    "  risk of its calls up to: read",
    "  model tier: inherit",
    "  mode: worker",
    "  limits of one run: 1 turns, $0",
    "  class of its prompt and description: pseudonymizable: a cloud model may read it",
  ]) {
    expect(added.err).toContain(line);
  }
  // The author in the file does not count.
  expect(await list()).toContain("shorten 1.0.0 (yours)\n    Shortens an example text.");

  const used = await add({}, { prompt: "Shorten it well." });
  expect(used.err).toContain("Give the changed agent a new version.");
  const prompt = await add({ version: "1.0.1" }, { prompt: "Shorten it well." });
  expect(prompt.asked[0]).toContain("Replace your agent?");
  expect(prompt.err).toContain("What it may do stays the same.\nOnly this differs: prompt");
  const more = await add({ version: "1.0.2" }, { tools: ["memory"], maxTurns: 3 });
  expect(more.err).toContain("  tools: memory (before: none)");
  expect(more.err).toContain("  limits of one run: 3 turns, $0 (before: 1 turns, $0)");
  expect(more.err).toContain("Also different: prompt");
  expect(await list()).toContain("shorten 1.0.2 (yours)");

  expect((await hn(["agents", "remove", "shorten"], "n")).err).toContain("Nothing was changed.");
  expect(await hn(["agents", "remove", "shorten"], "y")).toMatchObject({
    code: 0,
    out: "The agent is removed.",
  });
  expect(await list()).not.toContain("shorten");
  expect((await hn(["agents", "remove", "shorten"], "y")).err).toContain("no such agent");
}, 30_000);

test("C-12 the vendor's agents, run_subagent and unknown tools are refused without a question", async () => {
  const { hn, add, list } = await setup();
  const before = await list();
  const refused = [
    [await add({ id: "coordinator", version: "9.0.0" }), "You did not add the agent"],
    [await hn(["agents", "remove", "coordinator"], "y"), "You did not add the agent"],
    [await add({}, { tools: ["run_subagent"] }), "cannot list `run_subagent`"],
    [await add({}, { tools: ["mcp__web__search"] }), "a tool that this node does not have"],
    [await add({}, { riskCeiling: "money" }), "body.riskCeiling: "],
    [await add({}, { extra: "synthetic" }), "The body of the agent is not valid"],
    [await add({ kind: "permission" }), "The file is no agent"],
    [await add({ id: "Not An Id" }), "The file is no agent"],
  ] as const;
  for (const [{ code, err, asked }, why] of refused) {
    expect(err).toContain(why);
    expect([why, code]).toEqual([why, 1]);
    if (!why.startsWith("You did not") || !err.includes("Remove")) expect(asked).toEqual([]);
  }
  expect(await list()).toBe(before);
}, 30_000);

test("C-12 hn asks for nothing that hostd did not explain", async () => {
  const effects: Preview["effect"][] = [
    { kind: "permission", looser: [], stricter: [] },
    { kind: "agent", before: null, after: null },
  ];
  for (const effect of effects) {
    const asked: string[] = [];
    const change_hash = `sha256:${"0".repeat(64)}`;
    const request = async (method: string) => {
      asked.push(method);
      return { status: "change", change_hash, replaces: null, effect };
    };
    const ask = async () => asked.push("the user") > 0;
    const code = await makeChange(
      { request } as never,
      { action: "add", kind: "agent", id: "shorten", version: "1.0.0", body: {} },
      { kind: "agent", show: () => "Add?", done: "Done.", reasons: () => undefined },
      { out: () => {}, err: () => {}, confirm: ask } as never,
    );
    expect([code, asked]).toEqual([1, ["object.preview"]]);
  }
}, 30_000);

test("an agent whose grants hostd cannot read can still be removed", async () => {
  const request = async (method: string) =>
    method === "object.apply"
      ? { status: "ack" }
      : {
          ...{ status: "change", change_hash: `sha256:${"0".repeat(64)}`, replaces: "x" },
          effect: { kind: "agent", before: null, after: null },
        };
  const out: string[] = [];
  const code = await makeChange(
    { request } as never,
    { action: "retire", ref: "x" },
    { kind: "agent", show: () => "Remove?", done: "Done.", reasons: () => undefined },
    { out: (line: string) => out.push(line), err: () => {}, confirm: async () => true } as never,
  );
  expect([code, out]).toEqual([0, ["Done."]]);
});

test("C-12 an agent can have every tool of the node but run_subagent", async () => {
  const { add } = await setup();
  const added = await add({}, { tools: ["memory", "query", "get_entity"] });
  expect(added.err).toContain("  tools: memory, query, get_entity");
  expect(added.code).toBe(0);
}, 30_000);

test("C-26 a prompt cannot write to the terminal", async () => {
  const { add } = await setup();
  const { err } = await add({}, { prompt: "One\u001b[2Jtwo\r\nthree" });
  expect(err).not.toContain("\u001b");
  expect(err).not.toContain("\r");
  expect(err).toContain("\n    three");
}, 30_000);

test("wrong arguments show the usage, and a file that is no JSON or too large is refused", async () => {
  const dir = fs.mkdtempSync(join(tmpdir(), "hn-agents-"));
  try {
    const hn = async (...args: string[]) => {
      const err: string[] = [];
      const code = await runCli(["agents", ...args], {
        env: { HN_DATA_DIR: join(dir, "none") },
        out: () => {},
        err: (line) => void err.push(line),
        stop: new AbortController().signal,
      });
      return [code, err.join("\n")] as const;
    };
    for (const args of [["add"], ["remove"], ["add", "a", "b"], ["clear", "a"], ["clear"]]) {
      const [code, err] = await hn(...args);
      expect([args, code]).toEqual([args, 2]);
      expect(err).toContain("hn agents add <file>");
    }
    const file = join(dir, "agent.json");
    expect(await hn("add", file)).toEqual([1, "The file cannot be read."]);
    fs.writeFileSync(file, "synthetic");
    expect(await hn("add", file)).toEqual([1, "The file is not JSON."]);
    fs.writeFileSync(file, " ".repeat(200 * 1024 + 1));
    expect(await hn("add", file)).toEqual([1, "The file is too large: more than 200 KiB."]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
