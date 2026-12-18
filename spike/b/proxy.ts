// P0-SPK-b throwaway: stands in for the host's /llm route. Listens on a Unix socket and forwards
// to llama-server over TCP. Logs one line per request (method, path, status) to stderr.
// Usage: bun proxy.ts <socket-path> <upstream-base-url>
import { rmSync } from "node:fs";

const [socket, upstream] = process.argv.slice(2);
if (!socket || !upstream) throw new Error("usage: bun proxy.ts <socket> <upstream>");
rmSync(socket, { force: true });

Bun.serve({
  unix: socket,
  async fetch(req) {
    const url = new URL(req.url);
    const target = new URL(url.pathname + url.search, upstream);
    const headers = new Headers(req.headers);
    headers.delete("authorization"); // agentd holds no keys; the host would attach them here
    headers.delete("host");
    const res = await fetch(target, {
      method: req.method,
      headers,
      body: req.body,
      duplex: "half",
    } as RequestInit);
    console.error(`proxy ${req.method} ${url.pathname} -> ${res.status}`);
    return new Response(res.body, { status: res.status, headers: res.headers });
  },
});
console.error(`proxy listening on ${socket} -> ${upstream}`);
