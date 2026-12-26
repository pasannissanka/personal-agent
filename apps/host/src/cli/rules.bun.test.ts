// `hn rules` through a running hostd. Without a jail, with a scripted model.
import { afterEach, expect, test } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchUnjailed, localRouting, serveModel } from "@hn/testkit";
import { connectLocal } from "../transport/index";
import { runCli } from "./index";
import { parseRule } from "./rules";

const MAIN = join(import.meta.dir, "../../../agentd/src/main.ts");
/** No run can start on Windows yet, as in local.bun.test.ts. */
const WIN = process.platform === "win32";
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const clean of cleanups.splice(0).reverse()) await clean();
});

/** A running hostd. `hn` runs a command on it; `answers` are what the user types. */
async function running() {
  const dataDir = fs.mkdtempSync(join(tmpdir(), "hn-rules-"));
  cleanups.push(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  fs.writeFileSync(join(dataDir, "model-routing.json"), JSON.stringify(localRouting()));
  const llm = await serveModel();
  cleanups.push(() => llm.stop());
  const env = {
    HN_DATA_DIR: dataDir,
    HN_NODE_KEY_PLACE: "file",
    HN_LLAMA_PORT: String(llm.port),
  };
  const stop = new AbortController();
  const ready = Promise.withResolvers<void>();
  const say = (line: string) => {
    if (line.includes("local.listening")) ready.resolve();
  };
  const launch = () => launchUnjailed(MAIN);
  const over = runCli([], { env, out: say, err: say, stop: stop.signal, launch });
  cleanups.push(() => {
    stop.abort();
    return over;
  });
  await Promise.race([ready.promise, over]);

  async function hn(args: string[], answer?: string | (() => Promise<string>)) {
    const out: string[] = [];
    const err: string[] = [];
    const asked: string[] = [];
    const prompt = {
      isTerminal: true,
      ask: async (question: string) => {
        asked.push(question);
        return typeof answer === "function" ? answer() : answer;
      },
      close() {},
    };
    const code = await runCli(args, {
      env,
      out: (line) => void out.push(line),
      err: (line) => void err.push(line),
      stop: new AbortController().signal,
      prompt,
    });
    return { code, out: out.join("\n"), err: err.join("\n"), asked };
  }
  const list = async () => (await hn(["rules"])).out;
  return { dataDir, hn, list };
}

test("hn rules adds, lists, replaces and removes a rule, and asks before it takes one away", async () => {
  const { hn, list } = await running();
  expect(await list()).toBe("There are no rules. The defaults apply.");
  const added = await hn(["rules", "add", "mine", "deny", "memory", "mcp__web__*"]);
  expect(added).toMatchObject({ code: 0, out: "The rule is in force.", asked: [] });
  expect(added.err).toContain("  memory (read, draft, reversible): from allow to deny");
  expect(added.err).not.toContain("Looser:");
  const deny = "mine (yours)\n  deny: memory, mcp__web__*";
  expect(await list()).toBe(deny);

  const ask = ["rules", "add", "mine", "ask", "--risk", "draft,reversible"];
  for (const answer of [undefined, "", "n", "yess", "please"]) {
    const refused = await hn(ask, answer);
    expect(refused).toMatchObject({ code: 1, out: "", asked: ["Replace your rule? [y/N]"] });
    expect(refused.err).toContain("  memory (read): from deny to allow");
    expect(refused.err).toContain("  memory (draft, reversible, irreversible): from deny to ask");
    expect(refused.err).toContain("  every tool (draft, reversible): from allow to ask");
    expect(refused.err).toEndWith("Nothing was changed.");
    expect(await list()).toBe(deny);
  }
  expect((await hn(ask, "y")).code).toBe(0);
  expect(await list()).toBe("mine (yours)\n  ask: every tool (draft, reversible)");

  const kept = await hn(["rules", "remove", "mine"], "no");
  expect(kept).toMatchObject({ code: 1, asked: ["Remove your rule? [y/N]"] });
  expect(kept.err).toContain("Looser:");
  expect(await list()).toContain("mine");
  expect(await hn(["rules", "remove", "mine"], " YES ")).toMatchObject({
    code: 0,
    out: "The rule is removed.",
  });
  expect(await list()).toBe("There are no rules. The defaults apply.");
  expect((await hn(["rules", "remove", "mine"], "y")).err).toContain("There is no such rule");
}, 30_000);

test("C-12 a rule that changed while hn asked is left alone", async () => {
  const { hn, list } = await running();
  await hn(["rules", "add", "mine", "deny", "memory"]);
  const late = await hn(["rules", "remove", "mine"], async () => {
    await hn(["rules", "add", "other", "ask", "memory"]);
    return "y";
  });
  expect(late.code).toBe(1);
  expect(late.err).toContain("The rules have changed since");
  expect(await list()).toContain("mine (yours)");
}, 30_000);

test("a pattern that no tool can have is refused, and a rule without effect says so", async () => {
  const { hn, list } = await running();
  const bad = await hn(["rules", "add", "mine", "deny", "Memory"]);
  expect(bad.code).toBe(1);
  expect(bad.err).toContain("hostd refused the rule");
  expect(await list()).toContain("There are no rules");
  const idle = await hn(["rules", "add", "mine", "ask", "--risk", "money"]);
  expect(idle).toMatchObject({ code: 0, asked: [] });
  expect(idle.err).toContain("No call gets another answer");
}, 30_000);

test("hostd pages the objects by their reference and lists agents too", async () => {
  const { hn, list, dataDir } = await running();
  const ids = Array.from({ length: 52 }, (_, n) => `r${99 - n}`);
  const me = await connectLocal({ dataDir });
  cleanups.push(() => me.close());
  for (const id of ids) {
    const body = { rules: [{ effect: "ask", tools: ["memory"] }] };
    const change = { action: "add", kind: "permission", id, version: "1.0.0", body } as const;
    const preview = await me.request("object.preview", { change });
    if (preview.status !== "change") throw new Error(JSON.stringify(preview));
    const { change_hash } = preview;
    expect(await me.request("object.apply", { change, change_hash })).toEqual({ status: "ack" });
  }
  const first = await me.request("object.list", { kind: "permission" });
  expect(first).toMatchObject({ status: "objects", more: true });
  expect((await list()).match(/^r\d+/gm)?.join()).toBe(ids.join());
  const agents = await me.request("object.list", { kind: "agent" });
  if (agents.status !== "objects") throw new Error(JSON.stringify(agents));
  const vendor = agents.items.find((o) => o.id === "coordinator");
  expect(vendor).toMatchObject({ kind: "agent", author: "vendor" });
  const change = { action: "retire", ref: vendor?.ref as string } as const;
  expect(await me.request("object.preview", { change })).toMatchObject({ code: "not_yours" });
  expect((await hn(["rules", "remove", "coordinator"], "y")).code).toBe(1);
}, 60_000);

test.skipIf(WIN).each([
  ["approve", 1],
  ["reject", 0],
])(
  "C-13 with a rule that asks, hn ask stops, and hn %s lets the run go on",
  async (how, notes) => {
    const { hn } = await running();
    expect((await hn(["rules", "add", "ask-memory", "ask", "memory"])).code).toBe(0);
    const asked = await hn(["ask", "Remember my gym time."]);
    expect(asked.code).toBe(1);
    expect(asked.err).toContain("The run waits for your approval:");
    const id = /hn approve (\w+)/.exec(asked.err)?.[1] as string;
    expect(await hn([how, id])).toMatchObject({ code: 0, out: "Noted." });
    expect((await hn(["memory"])).out.includes("gym is at")).toBe(notes === 1);
  },
  30_000,
);

test("C-12 wrong arguments show the usage: there is no allow, and no rule for nothing", async () => {
  const wrong = [
    ["add"],
    ["add", "mine"],
    ["add", "mine", "allow", "memory"],
    ["add", "mine", "ask"],
    ["add", "Mine", "ask", "memory"],
    ["add", "mine", "ask", "--risk"],
    ["add", "mine", "ask", "--risk", "huge"],
    ["add", "mine", "ask", "--risk", "read", "memory"],
    ["add", "mine", "ask", "--force", "memory"],
    ["remove"],
    ["remove", "a", "b"],
    ["clear"],
  ];
  for (const args of wrong) {
    const err: string[] = [];
    const code = await runCli(["rules", ...args], {
      env: { HN_DATA_DIR: join(tmpdir(), "hn-rules-none") },
      out: () => {},
      err: (line) => void err.push(line),
      stop: new AbortController().signal,
    });
    expect([args, code]).toEqual([args, 2]);
    expect(err.join("\n")).toContain("hn rules add");
  }
  expect(parseRule("mine", ["ask", "memory", "--risk", "read,draft"])).toEqual({
    id: "mine",
    effect: "ask",
    tools: ["memory"],
    risk: ["read", "draft"],
  });
});
