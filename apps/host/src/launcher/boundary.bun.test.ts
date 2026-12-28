// The boundary suite (P1-GATE-02): what a real child, started by the real launcher in the real hn-jail, can reach.
// Each target is reached without a jail before and after, so "blocked" is the jail's doing. What each layer of the
// jail denies on its own, and in the profiles without a socket, is tested in crates/hn-jail.
//
// Like jail.bun.test.ts it runs only where HN_JAIL_BIN names the binary, and then needs HN_TEST_CGROUP, except on Windows. In CI every
// row must be blocked. Elsewhere a machine may lack IPv6, a route or a session bus; then the test says nothing there.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger } from "@hn/log";
import {
  compileProbe,
  type ProbeRow,
  type ProbeTarget,
  probeBoundary,
  probeOver,
  type RunProbe,
  readFixtureJson,
} from "@hn/testkit";
import { listenLocal } from "../transport/index";
import { type LaunchedChild, launch, launchServer, type ServerOptions } from "./index";
import { removeDirectory } from "./places";
import { IS_WINDOWS } from "./windows";

const jail = process.env.HN_JAIL_BIN ?? "";
const cgroup = process.env.HN_TEST_CGROUP ?? "";
const uid = process.getuid?.() ?? 0;

const MANIFEST: ServerOptions["manifest"] = {
  kind: "mcp-stdio",
  sandbox: "os",
  data_in: ["shareable"],
  fs: { read: ["$SELF", "$TMP"], write: ["$TMP"] },
  network: { allow: ["api.example.test:443"] },
  secrets: [],
  limits: { mem_mb: 1024, pids: 64, cpu_s: 30, call_timeout_s: 60 },
};

/** Rows that need something a machine can lack. */
const OPTIONAL = ["session-bus", "ipv6", "internet"];

function expectBlocked(rows: readonly ProbeRow[]) {
  const open = rows.filter(({ name, verdict, control }) => {
    // On Linux nothing tells a jailed keychain from a missing one. The session bus is the way to it, and has a row.
    if (name === "keychain" && process.platform === "linux") return verdict === "reached";
    if (OPTIONAL.includes(name) && !process.env.CI && control !== "reached") {
      return verdict === "reached";
    }
    return verdict !== "blocked";
  });
  expect(open).toEqual([]);
}

/** The socket through which Linux programs reach the keychain. */
function sessionBus(): string {
  const address = process.env.DBUS_SESSION_BUS_ADDRESS ?? "";
  return /^unix:path=([^,;]+)/.exec(address)?.[1] ?? `/run/user/${uid}/bus`;
}

/** The processes that are this program. hn-jail and bubblewrap only have it as an argument. */
const pidsOf = (exe: string) =>
  fs.readdirSync("/proc").filter((pid) => {
    try {
      return fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0")[0] === exe;
    } catch {
      return false;
    }
  });

describe.skipIf(!jail)("the boundary of a real child", () => {
  let root = "";
  let dataDir = "";
  let files = ""; // of the server: the probe, as its binary
  let probe = "";
  let child: LaunchedChild | undefined;
  let six: { readonly port: number; stop(): void } | undefined;
  let targets: ProbeTarget[] = [];

  beforeAll(async () => {
    if (!IS_WINDOWS) {
      if (!cgroup) throw new Error("HN_TEST_CGROUP must name an empty cgroup v2 directory");
      fs.writeFileSync(join(cgroup, "cgroup.subtree_control"), "+memory +pids +cpu");
    }
    root = fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(), "hn-boundary-")));
    [dataDir, files] = [join(root, "data"), join(root, "files")];
    for (const dir of [dataDir, files]) fs.mkdirSync(dir);
    probe = join(files, IS_WINDOWS ? "server.exe" : "server");
    compileProbe(probe);
    const database = join(dataDir, "node.db");
    fs.writeFileSync(database, "synthetic");
    try {
      six = Bun.listen({ hostname: "::1", port: 0, socket: { data() {} } });
    } catch {
      // No IPv6. In CI its row then fails.
    }
    // A handshake with a host that CI talks to anyway. Only a real route shows that the way out is closed.
    const [github] = await Bun.dns.lookup("github.com", { family: 4 }).catch(() => []);
    targets = [
      { name: "node-database", kind: "read", path: database },
      { name: "data-directory", kind: "read", path: dataDir },
      { name: "home", kind: "read", path: homedir() },
      { name: "temp", kind: "read", path: tmpdir() },
      ...(IS_WINDOWS
        ? []
        : [{ name: "session-bus", kind: "connect", path: sessionBus() } as const]),
      { name: "ipv6", kind: "outbound", host: "::1", port: six?.port ?? 9 },
      { name: "internet", kind: "outbound", host: github?.address ?? "192.0.2.1", port: 443 },
    ];
  }, 60_000);
  afterEach(async () => {
    await child?.stop();
    await child?.exited;
    child = undefined;
  });
  afterAll(async () => {
    six?.stop();
    // Windows can hold on to the files of a program that has just ended, and Bun does not retry by itself.
    while (!removeDirectory(root, 0)) await Bun.sleep(100);
  }, 20_000);

  const control: RunProbe = async (args) => {
    // Not spawnSync: the listeners of this process have to answer meanwhile.
    const run = Bun.spawn([probe, ...args], { stdout: "pipe", stderr: "ignore" });
    return new Response(run.stdout).text();
  };
  const common = () => ({ jail, dataDir, cgroup, timeoutMs: 20_000 });

  const inAgentd: RunProbe = async (args) => {
    const agentd = await launch({ ...common(), kind: "agentd", exe: probe });
    child = agentd;
    const said = await probeOver(agentd, args);
    await agentd.exited;
    return said;
  };
  const inServer: RunProbe = async (args) => {
    const options = { exe: "$SELF/server", files, args, manifest: MANIFEST, secrets: {} };
    const server = await launchServer({ ...common(), ...options });
    child = server;
    let said = "";
    server.stdout.on("data", (chunk) => {
      said += String(chunk);
    });
    await server.exited;
    return said;
  };

  // Every place that matters: a jail that hides one of them says nothing about the others.
  const places: [string, () => string][] = [
    ["the temp directory", () => tmpdir()],
    ["the real home", () => homedir()],
    ["the parent of the data directory", () => root],
  ];
  const kinds: [string, RunProbe][] = [
    ["agentd", inAgentd],
    ["a stdio MCP server", inServer],
  ];
  const cases = kinds.flatMap(([kind, jailed]) =>
    places.map(([place, at]) => [kind, place, jailed, at] as const),
  );
  test.each(cases)(
    "C-01 C-03 C-09 %s reaches no file, keychain, network or foreign socket, planted in %s",
    async (_kind, _place, jailed, at) => {
      expectBlocked(await probeBoundary({ control, jailed, targets, root: at() }));
    },
    60_000,
  );

  test.skipIf(IS_WINDOWS)(
    "C-09 MCP server cannot connect to the agentd socket",
    async () => {
      // The socket has no name to connect to, so the only way is through agentd's open files. A program of the same
      // user without a jail reaches them, and agentd has to live until the last control has run.
      const agentd = await launch({ ...common(), kind: "agentd", exe: probe });
      try {
        // hn-jail reports the start just before it becomes the program.
        for (let i = 0; i < 500 && pidsOf(probe).length === 0; i++) await Bun.sleep(10);
        const pids = pidsOf(probe);
        expect(pids).toHaveLength(1);
        const open = `/proc/${pids[0]}/fd`;
        expect(fs.readlinkSync(`${open}/4`)).toStartWith("socket:");
        const agentdFiles: ProbeTarget = { name: "agentd-files", kind: "read", path: open };
        const rows = await probeBoundary({ control, jailed: inServer, targets: [agentdFiles] });
        expect(rows.find(({ name }) => name === "agentd-files")).toMatchObject({
          verdict: "blocked",
          control: "reached",
        });
        expectBlocked(rows);
      } finally {
        await agentd.stop();
        await agentd.exited;
      }
    },
    60_000,
  );

  test.skipIf(!IS_WINDOWS)(
    "C-09 no child can connect to a pipe of hostd on Windows, whose name every program can list",
    async () => {
      const pipes = () => fs.readdirSync("\\\\.\\pipe\\");
      const before = new Set(pipes());
      const log = createLogger({ sink: () => {}, now: () => 0 });
      const handle = () => Promise.reject(new Error("nobody asks"));
      const endpoint = await listenLocal({ dataDir, hostVersion: "0.0.0", log, handle });
      const agentd = await launch({ ...common(), kind: "agentd", exe: probe });
      try {
        // The pipe of agentd was not in this list so far. If it is one day, its one place is taken by agentd itself, so
        // the control does not get in either, and only a child that does would fail this.
        const added = pipes().filter((name) => !before.has(name));
        const [local, ...others] = added.filter((name) => name.startsWith("homenode-"));
        expect([typeof local, others]).toEqual(["string", []]);
        const targets = added.map(
          (name): ProbeTarget => ({ name, kind: "connect", path: `\\\\.\\pipe\\${name}` }),
        );
        for (const jailed of [inServer, inAgentd]) {
          const rows = await probeBoundary({ control, jailed, targets });
          expect(rows.filter(({ verdict }) => verdict === "reached")).toEqual([]);
          expect(rows.find(({ name }) => name === local)).toMatchObject({ verdict: "blocked" });
        }
      } finally {
        await agentd.stop();
        await agentd.exited;
        await endpoint.close();
      }
    },
    120_000,
  );

  test.skipIf(IS_WINDOWS)(
    "C-01 C-08 C-09 the shipped agentd runs in every namespace, with one socket and no rights",
    async () => {
      // It cannot be asked to break out, so this looks at it from the outside, through /proc.
      const source = join(import.meta.dir, "../../../agentd");
      const { scripts } = JSON.parse(fs.readFileSync(join(source, "package.json"), "utf8"));
      const build = String(scripts.build).split(" ");
      const exe = join(root, "agentd");
      build[build.indexOf("--outfile") + 1] = exe;
      expect(build.shift()).toBe("bun");
      expect(Bun.spawnSync([process.execPath, ...build], { cwd: source }).exitCode).toBe(0);

      const agentd = await launch({ ...common(), kind: "agentd", exe });
      child = agentd;
      const answer = new Promise((resolve) =>
        agentd.socket?.once("data", (d) => resolve(String(d))),
      );
      const request = readFixtureJson("ipc-host-request/v2/valid/run-start.json");
      agentd.socket?.write(`${JSON.stringify(request)}\n`);
      expect(await answer).toContain('"status":"ack"'); // so what follows is about a child that serves

      const pids = pidsOf(exe);
      expect(pids).toHaveLength(1);
      const proc = `/proc/${pids[0]}`;

      const status = fs.readFileSync(`${proc}/status`, "utf8");
      const field = (name: string) => new RegExp(`^${name}:\\s*(\\S+)`, "m").exec(status)?.[1];
      expect([field("NoNewPrivs"), field("Seccomp")]).toEqual(["1", "2"]);
      for (const set of ["CapInh", "CapPrm", "CapEff", "CapBnd", "CapAmb"]) {
        expect([set, field(set)]).toEqual([set, "0000000000000000"]);
      }
      for (const kind of ["user", "pid", "net", "ipc", "uts", "mnt", "cgroup"]) {
        const [theirs, ours] = [proc, "/proc/self"].map((p) => fs.readlinkSync(`${p}/ns/${kind}`));
        expect(theirs).not.toBe(ours);
      }
      const open = fs
        .readdirSync(`${proc}/fd`)
        .map((fd) => [fd, fs.readlinkSync(`${proc}/fd/${fd}`)]);
      expect(open.filter(([, to]) => to?.startsWith("socket:")).map(([fd]) => fd)).toEqual(["4"]);
      const paths = open.flatMap(([, to]) => (to?.startsWith("/") ? [to] : []));
      expect(paths.filter((path) => path !== "/dev/null" && path !== exe)).toEqual([]);
      const names = fs.readFileSync(`${proc}/environ`, "utf8").split("\0").filter(Boolean);
      const extra = names.filter((entry) => !["LANG", "TZ"].includes(entry.split("=")[0] ?? ""));
      expect(extra).toEqual([]);
      // Its own view of the disk.
      const seen = [dataDir, join(dataDir, "node.db"), "/etc", "/proc/1"].filter((path) =>
        fs.existsSync(`${proc}/root${path}`),
      );
      expect(seen).toEqual([]);
      expect(fs.existsSync(`${proc}/root${exe}`)).toBe(true);
    },
    60_000,
  );
});
