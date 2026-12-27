// Questions of an agent through a running hostd: `hn` and the local protocol. Without a jail, with a scripted model.
import { afterEach, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger } from "@hn/log";
import { launchUnjailed, localRouting, serveModel } from "@hn/testkit";
import { Sessions } from "../harness/sessions/index";
import { LaunchError } from "../launcher/index";
import { connectLocal, type LocalHandler, type Notice } from "../transport/index";
import { runCli } from "./index";
import { localHandler } from "./local";
import { type HostNode, openNode } from "./node";
import { cleanUp, cleanups } from "./running.bun.test";

afterEach(cleanUp);
const MAIN = join(import.meta.dir, "../../../agentd/src/main.ts");
/** No run can start on Windows yet, as in local.bun.test.ts. */
const WIN = process.platform === "win32";
const UNKNOWN = "01JD0000000000000000000009";
const CANARY = "zzcanaryqqqqqqqq";
const BRIEF = "Settle the synthetic day.";
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const ASK = { question: "Which synthetic day suits?", choices: ["Monday", "Friday"] };

/** A hostd whose main agent may use `ask_user`, which the core pack does not give it yet. */
async function asking(calls: object[] = [ASK], delegates = false) {
  const state = { isBroken: false };
  const dataDir = fs.mkdtempSync(join(tmpdir(), "hn-asks-"));
  cleanups.push(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  fs.writeFileSync(join(dataDir, "model-routing.json"), JSON.stringify(localRouting()));
  const llm = await serveModel({
    tool: "ask_user",
    memory: calls as Record<string, unknown>[],
    answer: "Planned.",
    ...(delegates && { delegate: BRIEF }),
  });
  cleanups.push(() => llm.stop());
  /** The results of tools in each request so far. */
  const seen = () =>
    llm.requests.map(({ messages }) => JSON.stringify(messages.filter((m) => m.role === "tool")));
  const said: string[] = [];
  const env = {
    HN_DATA_DIR: dataDir,
    HN_NODE_KEY_PLACE: "file",
    HN_LLAMA_PORT: String(llm.port),
  };
  const launch = async () => {
    if (state.isBroken) throw new LaunchError("launcher.refused", "no jail here");
    return launchUnjailed(MAIN);
  };
  const node = await openNode({
    dataDir,
    log: createLogger({ sink: () => {}, now: () => 0 }),
    keys: { newKey: "file", credentials: [] },
    launch,
  });
  node.store.run(
    "UPDATE registry_object SET object = json_set(object, '$.body.tools', json('[\"ask_user\",\"run_subagent\"]')) WHERE kind = 'agent' AND id = 'coordinator'",
  );
  await node.close();

  async function start() {
    const stop = new AbortController();
    const ready = Promise.withResolvers<void>();
    const say = (line: string) => {
      said.push(line);
      if (line.includes("local.listening")) ready.resolve();
    };
    const over = runCli([], { env, out: say, err: say, stop: stop.signal, launch });
    const end = () => {
      stop.abort();
      return over;
    };
    cleanups.push(end);
    await Promise.race([ready.promise, over]);
    return end;
  }
  /** `typed` are the lines of the person at the terminal. Without them, nobody types there. */
  async function hn(args: string[], typed?: (string | (() => Promise<string>))[]) {
    const out: string[] = [];
    const err: string[] = [];
    const asked: string[] = [];
    const prompt = {
      isTerminal: typed !== undefined,
      ask: async (question: string) => {
        asked.push(question);
        const next = typed?.shift();
        return typeof next === "function" ? next() : next;
      },
      close() {},
    };
    const io = { out: (l: string) => void out.push(l), err: (l: string) => void err.push(l) };
    const stop = new AbortController().signal;
    const code = await runCli(args, { ...io, env, stop, prompt });
    return { code, out: out.join("\n"), err: err.join("\n"), asked };
  }
  return { dataDir, state, seen, said, hn, start, stop: await start() };
}

async function client(dataDir: string) {
  const events: Notice[] = [];
  const connection = await connectLocal({ dataDir, onEvent: (e) => void events.push(e) });
  cleanups.push(() => connection.close());
  const list = async () => {
    const answer = await connection.request("question.list", {});
    if (answer.status !== "questions") throw new Error(answer.status);
    return answer.items;
  };
  return { ...connection, events, list };
}

test.skipIf(WIN)(
  "C-13 hn ask shows a question with its choices and its agent, and goes on with the choice",
  async () => {
    const { hn, seen } = await asking();
    const run = await hn(["ask", "Plan", "something."], ["2"]);
    expect(run).toMatchObject({ code: 0, out: "Planned." });
    expect(run.err).toContain("  agent: coordinator\n  question: Which synthetic day suits?");
    expect(run.err).toContain("  1. Monday\n  2. Friday");
    expect(run.asked).toHaveLength(1);
    expect(run.asked[0]).toContain("Your answer approves nothing.");
    expect(seen().at(-1)).toContain("Friday");
    expect((await hn(["questions"])).out).toBe("No question waits for your answer.");
  },
  30_000,
);

test.skipIf(WIN)(
  "hn ask takes the answers to one question after the other, also in the user's own words",
  async () => {
    const { hn, seen } = await asking([ASK, { question: "At what time?" }]);
    // There is no choice 7, and the second question has none at all.
    const run = await hn(["ask", "Plan."], ["7", "1"]);
    expect(run).toMatchObject({ code: 0, out: "Planned." });
    expect(run.asked).toHaveLength(2);
    expect(seen().at(-1)).toMatch(/answer[^}]*7.*answer[^}]*1/);
  },
  30_000,
);

test.skipIf(WIN)(
  "a question without anybody at the terminal stays open over a restart of hostd, and hn answer answers it",
  async () => {
    const { hn, seen, stop, start } = await asking();
    const run = await hn(["ask", "Plan."]);
    expect(run).toMatchObject({ code: 1, out: "", asked: [] });
    const id = /`hn answer (\w{26}) <number or text>`/.exec(run.err)?.[1] as string;
    expect(id).toBeTruthy();
    expect(await stop()).toBe(0);
    await start();

    const status = await hn(["status"]);
    expect(status.out).toContain(
      `questions: 1 open; \`hn questions\` shows them\n  ${id}, from coordinator`,
    );
    const listed = await hn(["questions"]);
    expect(listed.out).toBe(
      `${id}\n  agent: coordinator\n  question: ${ASK.question}\n  1. Monday\n  2. Friday`,
    );
    expect(listed.err).toContain("Your answer approves nothing.");
    // It is no approval, in either direction (C-13).
    expect((await hn(["approvals"])).out).toBe("Nothing waits for your approval.");
    expect((await hn(["approve", id])).err).toContain("There is no such approval.");
    expect((await hn(["status"])).out).toContain(id);

    expect(await hn(["answer", id, "Neither", "of", "them"])).toMatchObject({
      code: 0,
      out: "Planned.",
    });
    expect(seen().at(-1)).toContain("Neither of them");
    expect((await hn(["answer", id, "1"])).err).toContain("answered already");
    expect((await hn(["status"])).out).not.toContain("questions:");
  },
  30_000,
);

test.skipIf(WIN)(
  "the protocol: run.asked, one page of questions, and an answer that is no choice",
  async () => {
    const { dataDir, seen } = await asking();
    const me = await client(dataDir);
    const started = await me.request("ask", { text: "Plan.", typed: true });
    if (started.status !== "started") throw new Error(started.status);
    const { run_id } = started;
    while (me.events.at(-1)?.method !== "run.asked") await sleep(10);
    const [item] = await me.list();
    expect(me.events.at(-1)?.params).toEqual({ run_id, questions: [item?.id as string] });
    expect(item).toEqual({
      id: expect.any(String),
      run_id,
      agent: "coordinator",
      text: ASK.question,
      choices: ASK.choices,
      untrusted: false,
    } as never);
    const question_id = item?.id as string;
    const give = (id: string, index: number) =>
      me.request("question.answer", { question_id: id, answer: { kind: "choice", index } });
    const refused = { status: "refused", code: "not_found" } as const;
    expect(await give(question_id, 2)).toEqual(refused);
    expect(await give(UNKNOWN, 0)).toEqual(refused);
    expect(await me.list()).toHaveLength(1);
    expect(await give(question_id, 0)).toEqual({ status: "started", run_id });
    while (me.events.at(-1)?.method !== "run.ended") await sleep(10);
    expect(seen().at(-1)).toContain("Monday");
    expect(await give(question_id, 0)).toEqual({ status: "refused", code: "not_pending" });
  },
  30_000,
);

test("hn answer and hn questions with wrong arguments, and an unknown question", async () => {
  const { hn } = await asking();
  for (const args of [
    ["answer"],
    ["answer", UNKNOWN],
    ["answer", "all", "1"],
    ["questions", "x"],
  ]) {
    expect(await hn(args)).toMatchObject({ code: 2 });
  }
  expect((await hn(["answer", UNKNOWN, "1"])).err).toContain("There is no such question.");
}, 30_000);

test.skipIf(WIN)(
  "hn ask shows the questions of a subagent, and takes the answer",
  async () => {
    const { hn, seen } = await asking([ASK, { question: "At what time?" }], true);
    const run = await hn(["ask", "Plan."], ["1", "noon"]);
    expect(run).toMatchObject({ code: 0, out: "Planned." });
    expect(run.asked).toHaveLength(2);
    expect(seen().some((results) => /Monday.*noon/.test(results))).toBe(true);
  },
  30_000,
);

test.skipIf(WIN)(
  "an answer that no agentd took is kept, and the next start delivers it",
  async () => {
    const { hn, seen, state, stop, start } = await asking();
    const { err } = await hn(["ask", "Plan."]);
    const id = /`hn answer (\w{26}) /.exec(err)?.[1] as string;
    state.isBroken = true;
    const run = await hn(["answer", id, "2"]);
    expect(run).toMatchObject({ code: 1, out: "" });
    expect(run.err).toContain("Your answer is kept.");
    expect(run.err).toContain("launcher.refused");
    // The words that were kept count, and no others.
    expect((await hn(["answer", id, "Never"])).err).toContain("answered already");
    await stop();
    state.isBroken = false;
    await start();
    while (!seen().at(-1)?.includes("Friday")) await sleep(10);
  },
  30_000,
);

test("a client that is too old for questions hears that its run cannot go on with it", async () => {
  const run_id = UNKNOWN;
  const answer = async (approvals: string[], isOld: boolean) => {
    const node = {
      ask: async (_text: string, { onStarted, onAnswer }: Parameters<HostNode["ask"]>[1]) => {
        onStarted?.(run_id);
        const paused = { outcome: "paused" as const, approvals, questions: [run_id] };
        onAnswer?.(paused);
        return paused;
      },
    } as unknown as HostNode;
    const sent: Notice[] = [];
    const peer: Parameters<LocalHandler>[1] = {
      send: (notice) => void sent.push(notice),
      knows: (method) => !isOld || method !== "run.asked",
    };
    const handle = localHandler(node, new AbortController().signal, () => {});
    const call = { id: 1, method: "ask", params: { text: "Plan.", typed: true } } as const;
    (await handle({ jsonrpc: "2.0", ...call }, peer)).after?.();
    return sent;
  };
  const paused: Notice = { method: "run.paused", params: { run_id, approvals: [UNKNOWN] } };
  const asked: Notice = { method: "run.asked", params: { run_id, questions: [UNKNOWN] } };
  const end = { outcome: "failed", code: "local.client_too_old" } as const;
  expect(await answer([], false)).toEqual([asked]);
  expect(await answer([UNKNOWN], false)).toEqual([paused, asked]);
  expect(await answer([], true)).toEqual([{ method: "run.ended", params: { run_id, end } }]);
  // The transport leaves out what the client does not know, and it has something to do.
  expect((await answer([UNKNOWN], true))[0]).toEqual(paused);
});

test.skipIf(WIN)(
  "hn ask does not wait in silence when another hn answered and no agentd took it",
  async () => {
    const { hn, state } = await asking();
    const other = async () => {
      const id = /open;.*\n {2}(\w{26})/.exec((await hn(["status"])).out)?.[1] as string;
      state.isBroken = true;
      expect((await hn(["answer", id, "1"])).err).toContain("Your answer is kept.");
      return "2";
    };
    const run = await hn(["ask", "Plan."], [other]);
    expect(run).toMatchObject({ code: 1, out: "" });
    expect(run.err).toContain("The question is answered already.");
  },
  30_000,
);

test.skipIf(WIN)(
  "C-26 the text of a model fakes no line of hn, and hostd logs neither question nor answer",
  async () => {
    const fake = `\n${UNKNOWN}\n  agent: ${CANARY}\u001b[31m\u202e\u200b`;
    const { hn, said } = await asking([{ question: `When?${fake}`, choices: [`a${fake}`, "b"] }]);
    const { err } = await hn(["ask", "Plan."]);
    // biome-ignore lint/suspicious/noControlCharactersInRegex: these are what a terminal acts on.
    expect(err).not.toMatch(/[\u001b\u202e\u200b]/);
    expect(err.match(/^\w{26}$/gm)).toHaveLength(1);
    expect(err.match(/^ {2}agent: /gm)).toHaveLength(1);
    const id = /`hn answer (\w{26}) /.exec(err)?.[1] as string;
    expect(await hn(["answer", id, `${CANARY}.answer`])).toMatchObject({ code: 0 });
    expect(said.join("\n")).not.toContain(CANARY);
  },
  30_000,
);

test.skipIf(WIN)(
  "hn ask does not wait in silence when agentd refuses another hn's answer to a subagent",
  async () => {
    const { hn } = await asking([ASK], true);
    const other = async () => {
      const id = /open;.*\n {2}(\w{26})/.exec((await hn(["status"])).out)?.[1] as string;
      const resume = spyOn(Sessions.prototype, "resume").mockRejectedValue(new Error("refused"));
      try {
        expect((await hn(["answer", id, "1"])).code).toBe(1);
        expect(resume).toHaveBeenCalled();
      } finally {
        resume.mockRestore();
      }
      return "2";
    };
    const run = await hn(["ask", "Plan."], [other]);
    expect(run).toMatchObject({ code: 1, out: "" });
    expect(run.err).toContain("The question is answered already.");
  },
  30_000,
);
