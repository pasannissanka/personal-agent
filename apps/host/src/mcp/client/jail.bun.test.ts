import { expect, test } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { redact } from "@hn/log";
import { compileProgram } from "@hn/testkit";
import type { ToolContext } from "../../harness/dispatch/index";
import { integrityOf, McpClient, pinOf } from "./index";

const jail = process.env.HN_JAIL_BIN ?? "";
const cgroup = process.env.HN_TEST_CGROUP ?? "";
if (jail && !cgroup) throw new Error("HN_JAIL_BIN is set, so HN_TEST_CGROUP must be too");

const TOOLS = ["look", "leak"].map((name) => ({
  name,
  description: "Synthetic tool.",
  inputSchema: { type: "object" },
}));

/** A small stdio MCP server. Its tool says whether it got its secret, and `leak` says the secret. */
const SERVER = `
import { createInterface } from "node:readline";
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  const token = process.env.NOTES_TOKEN ?? "";
  const text = params?.name === "leak" ? token : JSON.stringify({ length: token.length, ...params?.arguments });
  const result = method === "initialize"
    ? { protocolVersion: params.protocolVersion, capabilities: {}, serverInfo: {} }
    : method === "tools/list"
      ? { tools: ${JSON.stringify(TOOLS)} }
      : { content: [{ type: "text", text }] };
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
}`;

// Runs only where HN_JAIL_BIN names the real binary, as in CI's Linux jail job (see launcher/jail.bun.test.ts).
test.skipIf(!jail)(
  "P1-GATE-04 C-06 a real stdio server answers from the real hn-jail",
  async () => {
    const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "hn-mcp-")));
    const [dataDir, files] = [join(root, "data"), join(root, "files")];
    for (const dir of [dataDir, files]) fs.mkdirSync(dir);
    fs.writeFileSync(join(root, "server.ts"), SERVER);
    compileProgram(join(root, "server.ts"), join(files, "server"));
    fs.writeFileSync(join(cgroup, "cgroup.subtree_control"), "+memory +pids +cpu");
    const integrity = await integrityOf(files, ["$SELF/server"]);
    const faults: unknown[] = [];
    const client = new McpClient({
      connectors: [
        {
          manifest: {
            id: "notes",
            kind: "mcp-stdio",
            command: ["$SELF/server"],
            integrity,
            sandbox: "os",
            fs: { read: ["$SELF"], write: ["$TMP"] },
            network: { allow: [] },
            secrets: [{ env: "NOTES_TOKEN", vault: "notes/oauth" }],
            data_in: ["shareable"],
            data_out: "shareable",
            tools: {
              pinned: pinOf(TOOLS),
              default_risk: "read",
              approved: [{ name: "look" }, { name: "leak" }],
            },
            limits: { mem_mb: 1024, pids: 64, cpu_s: 30, call_timeout_s: 30 },
          },
          tools: TOOLS,
          files,
        },
      ],
      egress: { mcp: () => Promise.reject(new Error("a stdio server has no way to the gateway")) },
      launch: { jail, dataDir, cgroup, timeoutMs: 20_000 },
      onFault: (error) => faults.push(error),
    });
    const token = "synthetic-notes-token";
    const context = {
      runId: "run-synthetic",
      markBefore: "shareable",
      secret: () => redact(token),
    } as unknown as ToolContext;
    const call = async (name: string) => {
      const tool = client.tools.get(`mcp__notes__${name}`);
      if (!tool || !("run" in tool)) throw new Error("no such tool");
      return tool.run({ echo: "é" }, context);
    };
    try {
      const looked = await call("look");
      expect(faults).toEqual([]);
      expect(looked).toEqual({
        status: "ok",
        content: { content: [{ type: "text", text: `{"length":${token.length},"echo":"é"}` }] },
        dataClass: "shareable",
      });
      expect(faults).toEqual([]);
      expect(await call("leak")).toEqual({
        status: "failed",
        code: "tool_error",
        dataClass: "shareable",
      });
    } finally {
      await client.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
  60_000,
);
