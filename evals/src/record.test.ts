import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { LlmProvider } from "@hn/llm";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EvalCase } from "./index";
import { type RecordOptions, record, type Subject } from "./record";
import { replay } from "./replay";
import { routing } from "./routing.fixture";
import { loadSuites, type Suite } from "./suites";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

const item = (id: string): EvalCase => ({
  id,
  suite: "routing",
  synthetic: true,
  tags: [],
  input: { message: `plan ${id}` },
  expect: {},
});

type Request = Parameters<ReturnType<LlmProvider["model"]>["getResponse"]>[0];
const ask = async (models: LlmProvider, run: string, input: string, stream = false) => {
  const request: Request = {
    systemInstructions: "Be brief.",
    input,
    modelSettings: {},
    tools: [],
    outputType: "text",
    handoffs: [],
    tracing: false,
  };
  const model = models.model("main_agent", { run });
  if (!stream) return JSON.stringify((await model.getResponse(request)).output);
  for await (const event of model.getStreamedResponse(request))
    if (event.type === "response_done") return JSON.stringify(event.response.output);
  return "";
};
/** Two calls, the second with the answer of the first. */
const subject: Subject = async ({ input }, models, run) => {
  const first = await ask(models, run, (input as { message: string }).message);
  const second = await ask(models, run, first.includes("reply 1") ? "go on" : "stop", true);
  return second.includes("reply 2");
};

const KEY = "SENTINEL-key";
/** Plays hostd: one answer per call, 100 tokens in and 50 out, which costs 0.2 USD. */
function host(
  answer: (call: number) => { text?: string; status?: number; usage?: object } = () => ({}),
) {
  const seen: { url: string; headers: Headers; body: { model: string } }[] = [];
  const fetch = async (input: string | URL | globalThis.Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    seen.push({ url: String(input), headers: new Headers(init?.headers), body });
    const { text, status = 200, usage } = answer(seen.length);
    if (status !== 200) return Response.json({ error: { message: KEY } }, { status });
    return Response.json(
      {
        id: `id-${KEY}`,
        object: "chat.completion",
        created: 0,
        model: body.model,
        system_fingerprint: KEY,
        choices: [
          {
            index: 0,
            finish_reason: "stop",
            message: { role: "assistant", content: text ?? `reply ${seen.length}` },
          },
        ],
        usage: usage ?? { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
      },
      { headers: { "x-key": KEY } },
    );
  };
  return { seen, route: { fetch, run: "run-SENTINEL" } };
}

function setup(ids: string[], over: Partial<RecordOptions> = {}) {
  const root = mkdtempSync(join(tmpdir(), "hn-record-"));
  roots.push(root);
  const suites: Suite[] = [{ id: "routing", cases: ids.map(item), cassettes: [] }];
  const options: RecordOptions = {
    root,
    suites,
    subjects: { routing: subject },
    routing: routing("active"),
    route: undefined,
    budgetUsd: 6,
    now: () => new Date(0),
    ...over,
  };
  const folder = join(root, "cassettes", "routing");
  const files = () => (existsSync(folder) ? readdirSync(folder).sort() : []);
  const text = (file: string) => readFileSync(join(folder, file), "utf8");
  const again = (used: Subject = subject) =>
    replay([{ id: "routing", cases: ids.map(item), cassettes: files() }], [], {
      subjects: { routing: used },
      routing: routing("draft"),
      read: (_suite, file) => JSON.parse(text(file)),
    });
  return { root, options, files, text, again };
}

describe("record", () => {
  it("records through the host's /llm route, and the replay needs no key and no network", async () => {
    const { seen, route } = host((call) => ({ text: `reply ${((call - 1) % 2) + 1}` }));
    const { options, files, again } = setup(["r-1", "r-2"], { route });
    const report = await record(options);
    expect(report).toEqual({
      status: "pass",
      lines: ["2 of 2 cases ran, 0 failed, 0.8 of 6 USD spent"],
    });
    expect(files()).toEqual(["r-1.json", "r-2.json"]);
    expect(seen).toHaveLength(4);
    for (const { url, headers } of seen) {
      expect(url).toBe("http://hn-host/llm/v1/chat/completions");
      expect(headers.get("x-hn-run")).toBe("run-SENTINEL");
      expect(headers.get("x-hn-job")).toBe("main_agent");
      expect(headers.get("x-hn-tier")).toBe("small");
    }

    vi.stubGlobal("fetch", () => expect.unreachable("no network in a replay"));
    try {
      const replayed = await again();
      expect(replayed).toEqual({ status: "pass", lines: ["routing: 2 cases, 2 replayed"] });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("C-21 writes no key, handle, header or provider data", async () => {
    vi.stubEnv("OPENAI_API_KEY", KEY);
    const { seen, route } = host();
    const { options, text } = setup(["r-1"], { route });
    expect((await record(options)).status).toBe("pass");
    expect(text("r-1.json")).not.toContain("SENTINEL");
    // Nor does the key of the environment go to the host.
    for (const { headers } of seen) expect(JSON.stringify([...headers])).not.toContain(KEY);
  });

  it("C-28 repo-guard pii-scan reads what was recorded", async () => {
    const guard = fileURLToPath(new URL("../../tools/repo-guard/src/main.ts", import.meta.url));
    const scan = async (reply: string) => {
      const { route } = host((call) => ({ text: `reply ${call} ${reply}` }));
      const { root, options, files } = setup(["r-1"], { route });
      const evals = join(root, "evals");
      mkdirSync(evals);
      await record({ ...options, root: evals });
      expect(files()).toEqual([]);
      expect(existsSync(join(evals, "cassettes/routing/r-1.json"))).toBe(true);
      const args = [guard, "pii-scan", "--root", root, "evals/cassettes/routing/r-1.json"];
      try {
        execFileSync("node", args, { stdio: "pipe" });
        return "clean";
      } catch {
        return "refused";
      }
    };
    expect(await scan("for a@example.com")).toBe("clean");
    // It refuses what is too large to scan, which shows that it does open the file. No invented address is needed here.
    expect(await scan("x".repeat(2 * 1024 * 1024))).toBe("refused");
  });

  it("starts no call once the budget is used up, also in the middle of a case", async () => {
    const { seen, route } = host();
    const { options, files } = setup(["r-1", "r-2"], { route, budgetUsd: 0.2 });
    const report = await record(options);
    expect(report.status).toBe("incomplete");
    expect(report.lines).toEqual([
      "1 of 2 cases ran, 0 failed, 0.2 of 0.2 USD spent",
      "the budget is used up",
      "case r-1 stopped: eval.budget_used",
    ]);
    expect(seen).toHaveLength(1);
    expect(files()).toEqual([]);
  });

  it("takes an answer that does not say its cost for one that used everything up", async () => {
    const { seen, route } = host(() => ({ usage: { prompt_tokens: 0, completion_tokens: 0 } }));
    const { options, files } = setup(["r-1", "r-2"], { route });
    const report = await record(options);
    expect(report.status).toBe("incomplete");
    expect(report.lines).toContain("case r-1 stopped: eval.unknown_cost");
    expect(report.lines[0]).toContain("6 of 6 USD");
    expect(seen).toHaveLength(1);
    expect(files()).toEqual([]);
  });

  it("does not fall back to another model, and an error is final even when it is swallowed", async () => {
    const { seen, route } = host((call) => (call === 1 ? { status: 503 } : {}));
    const swallow: Subject = async (_item, models, run) => {
      await ask(models, run, "one").catch(() => {});
      await ask(models, run, "two").catch(() => {});
      return true;
    };
    const { options, files } = setup(["r-1"], { route, subjects: { routing: swallow } });
    const report = await record(options);
    expect(report.status).toBe("incomplete");
    expect(report.lines).toContain("case r-1 stopped: llm.queued");
    expect(report.lines.join()).not.toContain("SENTINEL");
    expect(seen.map(({ body }) => body.model)).toEqual(["cloud:test-small"]);
    expect(files()).toEqual([]);
  });

  it("a case that fails keeps its old recording", async () => {
    const good = host();
    const { options, text } = setup(["r-1"], { route: good.route });
    await record(options);
    const before = text("r-1.json");
    const { route } = host(() => ({ text: "something else" }));
    expect((await record({ ...options, route })).status).toBe("fail");
    expect(text("r-1.json")).toBe(before);
  });

  it("keeps the first answer to a request that is made twice at once", async () => {
    const { route } = host();
    const twice: Subject = async (_item, models, run) => {
      const [a, b] = await Promise.all([ask(models, run, "same"), ask(models, run, "same")]);
      return a === b;
    };
    const { options, text, again } = setup(["r-1"], { route, subjects: { routing: twice } });
    expect((await record(options)).status).toBe("pass");
    expect(JSON.parse(text("r-1.json"))).toHaveLength(1);
    expect((await again(twice)).status).toBe("pass");
  });

  it.each([
    ["an id that is a path", "../r-1", subject, "eval.bad_case_id"],
    ["a case without a call", "r-1", async () => true, "eval.nothing_recorded"],
    [
      "an error of the code under test",
      "r-1",
      () => Promise.reject(new Error("SENTINEL")),
      "eval.error",
    ],
  ])("stops at %s", async (_name, id, used, code) => {
    const { route } = host();
    const { root, options } = setup([id], { route, subjects: { routing: used } });
    const report = await record(options);
    expect(report.status).toBe("incomplete");
    expect(report.lines.at(-1)).toBe(`case ${id} stopped: ${code}`);
    expect(readdirSync(root)).toEqual([]);
  });

  it("calls nothing and names all that is missing", async () => {
    const { options } = setup(["r-1"], { subjects: {}, routing: routing("draft") });
    const report = await record(options);
    expect(report.status).toBe("incomplete");
    expect(report.lines).toHaveLength(3);
    const { seen, route } = host();
    expect((await record({ ...options, route })).lines).toHaveLength(2);
    expect(seen).toEqual([]);
  });
});

describe("replay of a recording", () => {
  const recorded = async () => {
    const made = setup(["r-1"], { route: host().route });
    await record(made.options);
    return made;
  };

  it("fails when the prompt surface changed, even when the miss is swallowed", async () => {
    const { again } = await recorded();
    const report = await again(async (_item, models, run) => {
      await ask(models, run, "another prompt").catch(() => {});
      return true;
    });
    expect(report.status).toBe("fail");
    expect(report.lines.at(-1)).toMatch(/r-1\.json: prompt surface changed.*eval:record/);
  });

  it("fails when the case does", async () => {
    const { again } = await recorded();
    const report = await again(async () => false);
    expect(report.status).toBe("fail");
    expect(report.lines.at(-1)).toContain("the case failed");
  });

  it.each([
    ["a file of no case", "gone.json", [], "no case has this name"],
    ["a file that is no list", "r-1.json", {}, "not a list"],
    ["an edited cassette", "r-1.json", [{ key: "SENTINEL" }], "llm.cassette_invalid"],
  ])("fails on %s", async (_name, file, content, why) => {
    const suites: Suite[] = [{ id: "routing", cases: [item("r-1")], cassettes: [file] }];
    const report = await replay(suites, [], {
      subjects: { routing: subject },
      routing: routing("draft"),
      read: () => content,
    });
    expect(report.status).toBe("fail");
    expect(report.lines.at(-1)).toContain(why);
    expect(report.lines.join()).not.toContain("SENTINEL");
  });

  it("the suite loader finds the files that were written", async () => {
    const { root } = await recorded();
    expect(loadSuites(root)[0]?.cassettes).toEqual(["r-1.json"]);
  });
});
