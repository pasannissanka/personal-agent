// settings.json in the data directory: what a service needs to start hostd without variables.
import { afterEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger } from "@hn/log";
import { launchUnjailed, runProgram, serveModel } from "@hn/testkit";
import { type Io, optionsOf, runCli } from "./index";
import { openNode } from "./node";

const MAIN = join(import.meta.dir, "../../../agentd/src/main.ts");
const HOSTD = join(import.meta.dir, "../main.ts");
const WIN = process.platform === "win32";
const CANARY = "zzcanaryqqqq";
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const clean of cleanups.splice(0).reverse()) await clean();
});

/** A data directory, with `settings` as the text of its settings.json. */
function dataDir(settings?: string): string {
  const dir = fs.mkdtempSync(join(tmpdir(), "hn-set-"));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  if (settings !== undefined) fs.writeFileSync(join(dir, "settings.json"), settings);
  return dir;
}

function io(env: Io["env"], more: Partial<Io> = {}) {
  const said: string[] = [];
  const say = (line: string) => void said.push(line);
  return { said, env, out: say, err: say, stop: new AbortController().signal, ...more };
}

function refusal(dir: string, env: Io["env"] = {}) {
  try {
    optionsOf(io({ HN_DATA_DIR: dir, ...env }));
  } catch (error) {
    const { code, message } = error as Error & { code?: string };
    return { code, message: message.replaceAll(dir, "") };
  }
  return { code: "accepted", message: "" };
}

/** Starts hostd with a stop that has already come, so that one which does start ends at once. */
async function startAndStop(dir: string, env: Io["env"] = {}) {
  const all = { HN_DATA_DIR: dir, HN_NODE_KEY_PLACE: "file", ...env };
  const own = io(all, { stop: AbortSignal.abort() });
  return { code: await runCli([], own), said: own.said.join("\n") };
}

describe("settings.json", () => {
  const read = (text: string | undefined, env: Io["env"] = {}) => {
    const { llamaServerPort, keys } = optionsOf(io({ HN_DATA_DIR: dataDir(text), ...env }));
    return [llamaServerPort, keys];
  };
  const inFile = { newKey: "file" } as const;
  const BOTH = '{"llamaServerPort":9001,"nodeKeyPlace":"file"}';

  test("gives the port and the place of the node key; no file, no settings", () => {
    expect(read(BOTH)).toEqual([9001, inFile]);
    expect(read('{"llamaServerPort":65535,"nodeKeyPlace":"keychain"}')).toEqual([65535, undefined]);
    expect(read('{"llamaServerPort":1}')).toEqual([1, undefined]);
    expect(read("{}")).toEqual([undefined, undefined]);
    expect(read(undefined)).toEqual([undefined, undefined]);
  });

  test("a variable wins when it is set, and an empty one counts as unset", () => {
    const env = { HN_LLAMA_PORT: "9002", HN_NODE_KEY_PLACE: "keychain" };
    expect(read(BOTH, env)).toEqual([9002, undefined]);
    expect(read('{"nodeKeyPlace":"keychain"}', { HN_NODE_KEY_PLACE: "file" })[1]).toEqual(inFile);
    expect(read(BOTH, { HN_LLAMA_PORT: "", HN_NODE_KEY_PLACE: "" })).toEqual([9001, inFile]);
  });

  test("a HN_NODE_KEY_PLACE that is neither file nor keychain is refused and named", () => {
    const { code, message } = refusal(dataDir(), { HN_NODE_KEY_PLACE: CANARY });
    expect(code).toBe("cli.bad_setting");
    expect(message).toContain("HN_NODE_KEY_PLACE");
    expect(message).not.toContain(CANARY);
  });

  test.each([
    ["not JSON", `{ ${CANARY}`, ""],
    ["an array", `["${CANARY}"]`, ""],
    ["null", "null", ""],
    ["an unknown setting", `{"colour":"${CANARY}"}`, "colour"],
    ["a name of 40 signs", `{"${"a".repeat(40)}":1}`, "a".repeat(40)],
    ["port 0", '{"llamaServerPort":0}', "llamaServerPort"],
    ["port 65536", '{"llamaServerPort":65536}', "llamaServerPort"],
    ["port 1.5", '{"llamaServerPort":1.5}', "llamaServerPort"],
    ["a port as text", '{"llamaServerPort":"8080"}', "llamaServerPort"],
    ["port null", '{"llamaServerPort":null}', "llamaServerPort"],
    ["another key place", `{"nodeKeyPlace":"${CANARY}"}`, "nodeKeyPlace"],
    ["a key place that is true", '{"nodeKeyPlace":true}', "nodeKeyPlace"],
  ])("C-21 C-26 %s is refused, naming the setting and no content", (_, text, name) => {
    const { code, message } = refusal(dataDir(text));
    expect(code).toBe("cli.bad_setting");
    expect(message).toContain("settings.json");
    expect(message).toContain(name);
    for (const value of [CANARY, "65536", "8080", "1.5", "true"]) {
      expect(message).not.toContain(value);
    }
  });

  test("a directory in place of the file is refused", () => {
    const dir = dataDir();
    fs.mkdirSync(join(dir, "settings.json"));
    const { code, message } = refusal(dir);
    expect(code).toBe("cli.bad_setting");
    expect(message).toContain("settings.json");
  });

  test.each(["sk-canary-zz1234", "a".repeat(41), `${CANARY} with spaces`])(
    "C-21 an unknown setting whose name could be a secret is not repeated (%#)",
    (name) => {
      const { code, message } = refusal(dataDir(JSON.stringify({ [name]: 1 })));
      expect(code).toBe("cli.bad_setting");
      expect(message).toMatch(/unknown/i);
      expect(message).not.toContain(name);
    },
  );

  test.each([
    "jail",
    "hnJailBin",
    "HN_JAIL_BIN",
    "agentd",
    "HN_AGENTD_BIN",
    "engined",
    "HN_ENGINED_BIN",
    "cgroup",
    "HN_CGROUP",
    "HN_DEV_UNJAILED",
    "unjailed",
    "dataDir",
    "__proto__",
  ])("C-07 %s cannot be set by the file, and hostd does not start", async (name) => {
    // Written as text: in an object literal `__proto__` would be no key of its own.
    const dir = dataDir(`{"nodeKeyPlace":"file",${JSON.stringify(name)}:"/tmp/${CANARY}"}`);
    const { code, said } = await startAndStop(dir);
    expect(code).toBe(78);
    expect(said).toContain("cli.bad_setting");
    expect(said).toContain(name);
    expect(said).not.toContain(CANARY);
    expect(fs.existsSync(join(dir, "local"))).toBe(false);
  });
});

describe("the programs that hostd starts", () => {
  const VARIABLES = ["HN_JAIL_BIN", "HN_AGENTD_BIN", "HN_ENGINED_BIN"];

  test.each(VARIABLES)("C-07 a built hostd does not start with %s, and names it", async (name) => {
    const dir = dataDir();
    const env = { HN_DATA_DIR: dir, HN_NODE_KEY_PLACE: "file" };
    const own = io({ ...env, [name]: `/tmp/${CANARY}` }, { isBuilt: true });
    expect(await runCli([], own)).toBe(78);
    expect(own.said.join("\n")).toContain(name);
    expect(own.said.join("\n")).not.toContain(CANARY);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  test("a hostd from a checkout takes the variables, and a built one an empty one", () => {
    const set = (value: string) => Object.fromEntries(VARIABLES.map((name) => [name, value]));
    const dir = { HN_DATA_DIR: dataDir() };
    expect(() => optionsOf(io({ ...dir, ...set("/tmp/other") }))).not.toThrow();
    expect(() => optionsOf(io({ ...dir, ...set("") }, { isBuilt: true }))).not.toThrow();
  });
});

describe("exit codes", () => {
  test("a bad HN_LLAMA_PORT is 78", async () => {
    expect((await startAndStop(dataDir(), { HN_LLAMA_PORT: "none" })).code).toBe(78);
  });

  test("stopped is 0", async () => {
    expect((await startAndStop(dataDir())).code).toBe(0);
  });

  test.skipIf(WIN)("a data directory that others can write to is 78", async () => {
    const dir = dataDir();
    fs.chmodSync(dir, 0o777);
    const { code, said } = await startAndStop(dir);
    expect(said).toContain("transport.unsafe_directory");
    expect(code).toBe(78);
  });

  test.skipIf(WIN)("a data directory with too long a path for the socket is 78", async () => {
    const { code, said } = await startAndStop(join(dataDir(), "d".repeat(120)));
    expect(said).toContain("transport.path_too_long");
    expect(code).toBe(78);
  });

  test("another failure is 1", async () => {
    const dir = dataDir();
    const log = createLogger({ sink: () => {}, now: () => 0 });
    const keys = { newKey: "file" as const, credentials: [] };
    const node = await openNode({ dataDir: dir, log, keys, launch: () => Promise.reject() });
    cleanups.push(() => node.close());
    const { code, said } = await startAndStop(dir);
    expect(said).toContain("cli.node_in_use");
    expect(code).toBe(1);
    // It waits 5 seconds for the lock.
  }, 15_000);
});

/** hostd with only HN_DATA_DIR in its environment. */
async function hostd(dir: string) {
  const env = { HN_DATA_DIR: dir };
  const stop = new AbortController();
  const ready = Promise.withResolvers<void>();
  const say = (line: string) => void (line.includes("local.listening") && ready.resolve());
  const launch = () => launchUnjailed(MAIN);
  const over = runCli([], { env, out: say, err: say, stop: stop.signal, launch });
  cleanups.push(() => {
    stop.abort();
    return over;
  });
  await Promise.race([ready.promise, over]);
  async function hn(...args: string[]) {
    const own = io(env);
    return { code: await runCli(args, own), said: own.said.join("\n") };
  }
  const end = () => {
    stop.abort();
    return over;
  };
  return { hn, end };
}

describe("hostd without variables", () => {
  test("after hn setup for a local model it starts and answers", async () => {
    const llm = await serveModel();
    cleanups.push(() => llm.stop());
    const dir = dataDir();
    const answers = ["local", "qwen-example", String(llm.port)];
    const prompt = { isTerminal: true, ask: async () => answers.shift(), close() {} };
    const env = { HN_DATA_DIR: dir, HN_NODE_KEY_PLACE: "file" };
    expect(await runCli(["setup"], io(env, { prompt }))).toBe(0);

    const node = await hostd(dir);
    const before = llm.requests.length;
    expect((await node.hn("ask", "What is the plan for today?")).code).toBe(0);
    expect(llm.requests.length).toBeGreaterThan(before);
    expect(await node.end()).toBe(0);
  }, 30_000);

  test("without a model routing it starts, and hn status names hn setup", async () => {
    const node = await hostd(dataDir('{"nodeKeyPlace":"file"}'));
    const { code, said } = await node.hn("status");
    expect(code).toBe(0);
    expect(said).toContain("hostd: running");
    expect(said).toContain("hn setup");
    expect(await node.end()).toBe(0);
  }, 30_000);
});

describe.skipIf(WIN)("the hostd process", () => {
  // As a service manager does: waits until it takes clients, sends SIGTERM and passes on the exit code.
  const SERVICE = `"$0" "$1" 2>"$2" & pid=$!
    for i in $(seq 200); do grep -q local.listening "$2" && break; kill -0 $pid 2>/dev/null || break; sleep 0.1; done
    kill -TERM $pid 2>/dev/null; wait $pid`;
  async function service(dir: string) {
    // Nothing of this process's HN_ variables, and no way to a keychain.
    const env = { HN_DATA_DIR: dir, HOME: dir, PATH: process.env.PATH ?? "" };
    const log = join(dir, "hostd.err");
    const { code } = await runProgram("/bin/sh", ["-c", SERVICE, process.execPath, HOSTD, log], {
      env,
    });
    return { code, said: fs.readFileSync(log, "utf8") };
  }

  test("SIGTERM ends it with 0, and it starts again on the same directory", async () => {
    const dir = dataDir('{"nodeKeyPlace":"file"}');
    for (let i = 0; i < 2; i++) {
      const { code, said } = await service(dir);
      expect(said).toContain("local.listening");
      expect(code).toBe(0);
    }
  }, 60_000);

  test("a wrong settings.json ends it with 78", async () => {
    expect((await service(dataDir('{"nodeKeyPlace":"file","colour":1}'))).code).toBe(78);
  }, 60_000);
});
