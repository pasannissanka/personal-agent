/** Shared by the tests of `hn` against a running hostd; holds no tests. Without a jail, with a scripted model. */
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchUnjailed, localRouting, type ModelScript, serveModel } from "@hn/testkit";
import { runCli } from "./index";

const MAIN = join(import.meta.dir, "../../../agentd/src/main.ts");
export const cleanups: (() => unknown)[] = [];
/** For the `afterEach` of each test file: a hook in this file would run for only one of them. */
export async function cleanUp() {
  for (const clean of cleanups.splice(0).reverse()) await clean();
}

/** A running hostd. `hn` runs a command on it; `answers` are what the user types. */
export async function running(script?: ModelScript) {
  const dataDir = fs.mkdtempSync(join(tmpdir(), "hn-running-"));
  cleanups.push(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  fs.writeFileSync(join(dataDir, "model-routing.json"), JSON.stringify(localRouting()));
  const llm = await serveModel(script);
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
      isContainer: false,
    });
    return { code, out: out.join("\n"), err: err.join("\n"), asked };
  }
  return { dataDir, hn };
}
