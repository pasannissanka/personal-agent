import { expect, spyOn, test } from "bun:test";
import nodeFs, * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ToolContext } from "../../harness/dispatch/index";
import { integrityOf, McpClient, pinOf } from "./index";

// A real process, because the pipe to one queues differently from a stream in memory.
test.skipIf(process.platform === "win32")(
  "a server that answers without reading is stopped before it fills hostd's memory",
  async () => {
    const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "hn-mcp-")));
    const at = (name: string) => join(root, name);
    const [dataDir, files, cgroup, jail] = [at("data"), at("files"), at("cgroup"), at("jail")];
    for (const dir of [dataDir, files, cgroup]) fs.mkdirSync(dir);
    fs.writeFileSync(join(files, "server"), "", { mode: 0o755 });
    const statfs = spyOn(nodeFs, "statfsSync");
    statfs.mockReturnValue({ type: 0x63677270 } as unknown as fs.StatsFs); // "it is a cgroup v2"
    // In place of hn-jail and the server: it answers every id that may come, and never reads.
    const tools = [
      { name: "search", description: "Synthetic tool.", inputSchema: { type: "object" } },
    ];
    const result = JSON.stringify({ protocolVersion: "2025-11-25", content: [], tools });
    fs.writeFileSync(
      jail,
      `#!/bin/sh
for group in ${cgroup}/hn-*; do echo "usage_usec 0" > "$group/cpu.stat"; done
printf '{"status":"started"}\\n' >&3
exec 3>&-
while :; do
  for id in 1 2 3 4 5 6 7 8; do echo '{"jsonrpc":"2.0","id":'$id',"result":${result}}'; done
  sleep 0.05
done`,
      { mode: 0o755 },
    );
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
            secrets: [],
            data_in: ["shareable"],
            data_out: "shareable",
            tools: {
              pinned: pinOf(tools),
              default_risk: "read",
              approved: [{ name: "search" }],
            },
            limits: { mem_mb: 512, pids: 64, cpu_s: 30, call_timeout_s: 10 },
          },
          tools,
          files,
        },
      ],
      egress: { mcp: () => Promise.reject(new Error("not over HTTP")) },
      launch: { jail, dataDir, cgroup, timeoutMs: 5000 },
      onFault: (error) => faults.push(error),
    });
    const tool = client.tools.get("mcp__notes__search");
    if (!tool || !("run" in tool)) throw new Error("no such tool");
    const context = {
      runId: "run-synthetic",
      markBefore: "shareable",
    } as unknown as ToolContext;
    const call = () => tool.run({ query: "x".repeat(900_000) }, context);
    try {
      for (let i = 0; i < 4; i++) expect(await call()).toMatchObject({ status: "ok" });
      expect(await call()).toMatchObject({ status: "failed", code: "tool_error" });
      expect(faults).toMatchObject([{ code: "mcp.bad_answer" }]);
    } finally {
      await client.close();
      statfs.mockRestore();
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
  20_000,
);
