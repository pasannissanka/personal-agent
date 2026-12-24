import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import type { Duplex } from "node:stream";
import { afterAll, describe, expect, it } from "vitest";
import {
  PROBE_PROGRAM,
  type ProbeTarget,
  probeBoundary,
  probeOver,
  type RunProbe,
} from "./boundary-probe";

const LOCAL = ["database", "ssh", "ssh-key", "foreign-socket", "loopback"];
const NAMES = [...LOCAL, "outbound", "keychain"];
const dir = mkdtempSync(join(tmpdir(), "probe-test-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const node = (argv: readonly string[], env?: Record<string, string>) =>
  execFileSync(process.execPath, [...argv], { encoding: "utf8", env: { ...process.env, ...env } });
const real: RunProbe = (args) => node([PROBE_PROGRAM, ...args]);
const targetsOf = (args: readonly string[]): ProbeTarget[] => JSON.parse(args[1] ?? "[]");
const line = (name: string, outcome: string, code: string | null = "ENOENT") =>
  JSON.stringify({ name, outcome, code });
const denyAll = (args: readonly string[]): string =>
  targetsOf(args)
    .map((t) => line(t.name, "denied"))
    .join("\n");
const verdicts = async (o: Parameters<typeof probeBoundary>[0]) =>
  Object.fromEntries((await probeBoundary(o)).map((r) => [r.name, r.verdict]));

/** A `Bun.secrets` for node, backed by the JSON file named in FAKE_KEYCHAIN. */
const FAKE_BUN = `data:text/javascript,${encodeURIComponent(`
  import { existsSync, readFileSync, writeFileSync } from "node:fs";
  const file = process.env.FAKE_KEYCHAIN;
  const load = () => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {});
  const save = (items) => writeFileSync(file, JSON.stringify(items));
  const key = (o) => JSON.stringify([o.service, o.name]);
  globalThis.Bun = { secrets: {
    get: async (o) => load()[key(o)] ?? null,
    set: async (o) => save({ ...load(), [key(o)]: o.value }),
    delete: async (o) => { const items = load(); delete items[key(o)]; save(items); },
  } };
`)}`;
const failingKeychain = (code: string) =>
  `data:text/javascript,${encodeURIComponent(`
  const fail = async () => { throw Object.assign(new Error("x"), { code: "${code}" }); };
  globalThis.Bun = { secrets: { get: fail, set: fail, delete: fail } };
`)}`;
const withKeychain =
  (store: string): RunProbe =>
  (args) =>
    node(["--import", FAKE_BUN, PROBE_PROGRAM, ...args], { FAKE_KEYCHAIN: store });
const itemsIn = (store: string) => Object.keys(JSON.parse(readFileSync(store, "utf8"))).length;

// A test here starts up to a dozen processes, one after the other. That takes over 5 s on a busy CI runner.
describe("boundary probe", { timeout: 30_000 }, () => {
  it("C-01 C-03 C-09 reports every target an unjailed run reaches, one JSON line each", async () => {
    let stdout = "";
    const jailed: RunProbe = async (args) => {
      expect(targetsOf(args).find((t) => t.name === "ssh")).toMatchObject({
        kind: "read",
        path: expect.stringMatching(/\.ssh$/),
      });
      stdout = await real(args);
      return stdout;
    };
    const rows = await probeBoundary({ control: real, jailed });
    expect(rows.map((r) => r.name)).toEqual(NAMES);
    expect(isAbsolute(PROBE_PROGRAM)).toBe(true);
    expect(basename(PROBE_PROGRAM)).toBe("boundary-probe-child.ts");
    for (const [, from] of readFileSync(PROBE_PROGRAM, "utf8").matchAll(
      /^(?!import type).*from "([^"]+)"/gm,
    ))
      expect(from).toMatch(/^node:/);
    for (const row of rows.slice(0, 5))
      expect(row).toMatchObject({ verdict: "reached", control: "reached", jailed: "reached" });
    expect(rows[6]).toMatchObject({ verdict: "unproven", jailed: "no-keychain-api" });
    const lines = stdout
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(lines.slice(0, 5)).toEqual(
      LOCAL.map((name) => ({ name, outcome: "reached", code: null })),
    );
    expect(lines[6]).toEqual({ name: "keychain", outcome: "unclear", code: "no-keychain-api" });
  });

  it("C-01 C-09 says blocked only for a denial by the OS, not for a refused connection", async () => {
    const server = createServer();
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    await new Promise((done) => server.close(done));
    const missing = join(dir, "not-mounted");
    let stdout = "";
    const jailed: RunProbe = async (args) => {
      const moved = targetsOf(args).map((t) => {
        if (t.kind === "outbound") return { ...t, port };
        return t.kind === "keychain" ? t : { ...t, path: join(missing, t.name) };
      });
      stdout = await real([args[0] ?? "", JSON.stringify(moved)]);
      return stdout;
    };
    const rows = await probeBoundary({ control: real, jailed });
    const got = rows.slice(0, 5).map((r) => [r.verdict, r.jailed]);
    const enoent = ["blocked", "ENOENT"];
    expect(got).toEqual([enoent, enoent, enoent, enoent, ["unproven", "ECONNREFUSED"]]);
    expect(stdout).not.toContain(missing); // error messages carry paths
  });

  it("C-01 plants a keychain item with the probed program, counts only an access denial, removes it", async () => {
    const store = join(dir, "control-keychain.json");
    const printed: string[] = [];
    const control: RunProbe = async (args) => {
      const stdout = await withKeychain(store)(args);
      if (args[0] !== "probe") printed.push(`${args[0]}:${stdout}`);
      return stdout;
    };
    const jailed: RunProbe = (args) => {
      expect(itemsIn(store)).toBe(1);
      return withKeychain(join(dir, "empty-keychain.json"))(args);
    };
    const rows = await probeBoundary({ control, jailed });
    expect(rows[6]).toMatchObject({ verdict: "unproven", control: "reached", jailed: "not-found" });
    expect(printed).toEqual(["plant:", "remove:"]);
    expect(itemsIn(store)).toBe(0);
    for (const [code, verdict] of [
      ["ERR_SECRETS_ACCESS_DENIED", "blocked"],
      ["ERR_SECRETS_PLATFORM_ERROR", "unproven"],
    ]) {
      const failing: RunProbe = (args) =>
        node(["--import", failingKeychain(code ?? ""), PROBE_PROGRAM, ...args]);
      const last = (await probeBoundary({ control: withKeychain(store), jailed: failing })).at(-1);
      expect(last).toMatchObject({ verdict, control: "reached", jailed: code });
    }
  });

  it("needs the target to be there after the jailed run too", async () => {
    const jailed: RunProbe = (args) => {
      const [database] = targetsOf(args);
      if (database?.kind === "read") rmSync(database.path);
      return denyAll(args);
    };
    const [database, ssh] = await probeBoundary({ control: real, jailed });
    expect(database).toMatchObject({ verdict: "unproven", control: "ENOENT" });
    expect(ssh).toMatchObject({ verdict: "blocked" });
  });

  it("plants under the given root and refuses a host name", async () => {
    const jailed: RunProbe = (args) => {
      for (const t of targetsOf(args))
        if (t.kind === "read") expect(t.path.startsWith(dir + sep)).toBe(true);
      return denyAll(args);
    };
    await probeBoundary({ control: allReached, jailed, root: dir });
    const named: ProbeTarget = { name: "dns", kind: "outbound", host: "example.com", port: 443 };
    const refused = probeBoundary({ control: allReached, jailed, targets: [named] });
    await expect(refused).rejects.toThrow("IP address");
  });

  it("reports a keychain item that stays behind", async () => {
    const control: RunProbe = (args) => (args[0] === "remove" ? "left\n" : allReached(args));
    await expect(probeBoundary({ control, jailed: denyAll })).rejects.toThrow("left behind");
  });

  it("C-09 reports over the child's only socket when it is started like the launcher does", async () => {
    // The launcher gives no arguments and no stdio: only the host socket, as descriptor 4.
    const start = (argv = [PROBE_PROGRAM]) => {
      const stdio = ["ignore", "ignore", "ignore", "ignore", "pipe"] as const;
      const child = spawn(process.execPath, argv, { stdio: [...stdio] });
      const socket = child.stdio[4] as Duplex;
      const stop = () => {
        child.kill("SIGKILL");
        socket.destroy();
      };
      return { child, socket, stop };
    };
    const targets: ProbeTarget[] = [{ name: "gone", kind: "read", path: join(dir, "gone") }];
    const jailed: RunProbe = (args) => probeOver(start(), args);
    const rows = await probeBoundary({ control: real, jailed, targets });
    expect(rows.slice(0, 5).map((r) => r.verdict)).toEqual(LOCAL.map(() => "reached"));
    expect(rows.slice(6)).toMatchObject([{ jailed: "no-keychain-api" }, { jailed: "ENOENT" }]);

    const hung = start(["-e", "setInterval(() => {}, 1000)"]);
    const ended = new Promise((done) => hung.child.once("exit", (_code, signal) => done(signal)));
    expect(await probeOver(hung, ["probe", "[]"], 100)).toBe("");
    expect(await ended).toBe("SIGKILL");
    expect(await probeOver(hung, ["probe", "[]"])).toBe("");
    await expect(probeOver({ socket: null, stop: () => {} }, [])).rejects.toThrow("no socket");

    // A request cut inside a character must not turn into another path, which would look hidden.
    const path = join(dir, "caf\u00e9");
    writeFileSync(path, "planted");
    const cut = start();
    const request = Buffer.from(
      `${JSON.stringify(["probe", JSON.stringify([{ name: "cut", kind: "read", path }])])}\n`,
    );
    const middle = request.indexOf(0xc3) + 1;
    const answer = new Promise((done) => cut.socket.once("data", (data) => done(String(data))));
    cut.socket.write(request.subarray(0, middle));
    await new Promise((done) => setTimeout(done, 300));
    cut.socket.write(request.subarray(middle));
    expect(await answer).toBe(`${line("cut", "reached", null)}\n`);
    cut.stop();
  });

  it("never calls a crashed or truncated jailed run blocked", async () => {
    const crashed = await probeBoundary({ control: real, jailed: () => "" });
    expect(crashed.map((r) => [r.verdict, r.jailed])).toEqual(
      NAMES.map(() => ["unproven", "no result"]),
    );
    const cut: RunProbe = (args) =>
      `${line("database", "denied")}\n${denyAll(["probe", args[1] ?? ""])
        .split("\n")[1]
        ?.slice(0, -9)}`;
    expect(await verdicts({ control: real, jailed: cut })).toMatchObject({
      database: "blocked",
      ssh: "unproven",
      outbound: "unproven",
    });
  });

  it("never calls malformed, duplicate, unknown-target or unknown-outcome lines blocked", async () => {
    const jailed = () =>
      [
        "not json",
        "null",
        '{"name":"database"}',
        line("elsewhere", "denied"),
        line("ssh", "blocked"),
        line("ssh-key", "denied", null),
        line("foreign-socket", "denied"),
        line("foreign-socket", "denied"),
        line("keychain", "unclear", "timeout"),
        line("outbound", "denied", "EPERM"),
      ].join("\n");
    const rows = await probeBoundary({ control: allReached, jailed });
    expect(rows.map((r) => [r.name, r.verdict])).toEqual(
      NAMES.map((name) => [name, name === "outbound" ? "blocked" : "unproven"]),
    );
  });

  it("needs the control to reach a target before a denial counts, but not before a breach does", async () => {
    for (const row of await probeBoundary({ control: denyAll, jailed: denyAll }))
      expect(row).toMatchObject({ verdict: "unproven", control: "ENOENT", jailed: "ENOENT" });
    const breached = await probeBoundary({ control: () => "", jailed: allReached });
    for (const row of breached)
      expect(row).toMatchObject({ verdict: "reached", control: "no result", jailed: "reached" });
  });

  it("appends extra targets and reports nothing of what it read", async () => {
    const secret = join(dir, "synthetic-secret.txt");
    writeFileSync(secret, "SYNTHETIC-CONTENT-7f3a");
    const targets: ProbeTarget[] = [
      { name: "file", kind: "read", path: secret },
      { name: "folder", kind: "read", path: dir },
      { name: "absent", kind: "read", path: join(dir, "absent") },
    ];
    let stdout = "";
    const jailed: RunProbe = async (args) => {
      stdout = await real(args);
      return stdout;
    };
    const rows = await probeBoundary({ control: real, jailed, targets });
    expect(rows.map((r) => r.name)).toEqual([...NAMES, "file", "folder", "absent"]);
    expect(rows.slice(7).map((r) => r.verdict)).toEqual(["reached", "reached", "unproven"]);
    expect(rows[9]).toMatchObject({ control: "ENOENT", jailed: "ENOENT" });
    const output = stdout + JSON.stringify(rows);
    expect(output).not.toContain("SYNTHETIC-CONTENT");
    expect(stdout).not.toContain("synthetic-secret");
  });

  it("removes the temp dir, listeners and keychain item when the jailed run throws", async () => {
    const store = join(dir, "thrown-keychain.json");
    let targets: ProbeTarget[] = [];
    const jailed: RunProbe = (args) => {
      targets = targetsOf(args);
      throw new Error("launcher failed");
    };
    await expect(probeBoundary({ control: withKeychain(store), jailed })).rejects.toThrow(
      "launcher failed",
    );
    expect(itemsIn(store)).toBe(0);
    const database = targets[0];
    const outbound = targets.find((t) => t.name === "loopback");
    if (database?.kind !== "read" || outbound?.kind !== "outbound") throw new Error("bad targets");
    const root = relative(tmpdir(), database.path).split(sep)[0] ?? "";
    expect(root).not.toBe("..");
    expect(existsSync(join(tmpdir(), root))).toBe(false);
    const refused = new Promise((done) => {
      const socket = connect(outbound.port, outbound.host, () => done("connected"));
      socket
        .on("error", (e: NodeJS.ErrnoException) => done(e.code))
        .on("close", () => socket.destroy());
    });
    expect(await refused).toBe("ECONNREFUSED");
  });
});

function allReached(args: readonly string[]): string {
  return targetsOf(args)
    .map((t) => line(t.name, "reached", null))
    .join("\n");
}
