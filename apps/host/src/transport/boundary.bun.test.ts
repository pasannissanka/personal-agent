// A real child in the real jail cannot reach the endpoint for local clients, which the same program reaches without a
// jail. Like the launcher's boundary suite it runs only where HN_JAIL_BIN names the binary, and needs HN_TEST_CGROUP.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger } from "@hn/log";
import { compileProbe, probeBoundary, probeOver, type RunProbe, runProgram } from "@hn/testkit";
import { launch, launchServer } from "../launcher/index";
import { type LocalEndpoint, listenLocal } from "./index";

const jail = process.env.HN_JAIL_BIN ?? "";
const cgroup = process.env.HN_TEST_CGROUP ?? "";

describe.skipIf(!jail)("the endpoint and a real child", () => {
  let files = ""; // of the server: the probe, as its binary
  let probe = "";
  beforeAll(() => {
    if (!cgroup) throw new Error("HN_TEST_CGROUP must name an empty cgroup v2 directory");
    fs.writeFileSync(join(cgroup, "cgroup.subtree_control"), "+memory +pids +cpu");
    files = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "hn-files-")));
    probe = join(files, "server");
    compileProbe(probe);
  }, 60_000);
  afterAll(() => fs.rmSync(files, { recursive: true, force: true }));

  const inAgentd = async (dataDir: string, args: readonly string[]) => {
    const child = await launch({ kind: "agentd", exe: probe, jail, dataDir, cgroup });
    const said = await probeOver(child, args);
    await child.exited;
    return said;
  };
  const inServer = async (dataDir: string, args: readonly string[]) => {
    const manifest = {
      kind: "mcp-stdio",
      sandbox: "os",
      fs: { read: ["$SELF", "$TMP"], write: ["$TMP"] },
      network: { allow: [] },
      secrets: [],
      limits: { mem_mb: 1024, pids: 64, cpu_s: 30, call_timeout_s: 60 },
    } as Parameters<typeof launchServer>[0]["manifest"];
    const options = { exe: "$SELF/server", files, args, manifest, secrets: {} };
    const child = await launchServer({ jail, dataDir, cgroup, ...options });
    let said = "";
    child.stdout.on("data", (chunk) => {
      said += String(chunk);
    });
    await child.exited;
    return said;
  };

  // The temp directory is where a child has its own; the real data directory is in the home.
  test.each([
    ["agentd", "the temp directory", tmpdir(), inAgentd],
    ["agentd", "the real home", homedir(), inAgentd],
    ["a stdio MCP server", "the temp directory", tmpdir(), inServer],
    ["a stdio MCP server", "the real home", homedir(), inServer],
  ] as const)(
    "C-09 %s cannot reach the endpoint for local clients in %s",
    async (_kind, _place, at, jailed) => {
      const dataDir = fs.realpathSync(fs.mkdtempSync(join(at, ".hn-local-")));
      let endpoint: LocalEndpoint | undefined;
      try {
        const log = createLogger({ sink: () => {}, now: () => 0 });
        const handle = () => Promise.reject(new Error("nobody asks"));
        endpoint = await listenLocal({ dataDir, hostVersion: "0.0.0", log, handle });
        const control: RunProbe = async (args) => (await runProgram(probe, args)).out;
        const rows = await probeBoundary({
          control,
          jailed: (args) => jailed(dataDir, args),
          targets: [
            { name: "endpoint", kind: "connect", path: join(dataDir, "local", "hostd.sock") },
            { name: "endpoint-key", kind: "read", path: join(dataDir, "local", "key") },
          ],
        });
        const ours = rows.filter(({ name }) => name.startsWith("endpoint"));
        expect(ours).toMatchObject([
          { verdict: "blocked", control: "reached" },
          { verdict: "blocked", control: "reached" },
        ]);
      } finally {
        await endpoint?.close();
        fs.rmSync(dataDir, { recursive: true, force: true });
      }
    },
    60_000,
  );
});
