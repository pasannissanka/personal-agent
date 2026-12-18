# P0-SPK-b: Agents SDK on Bun and Node

Throwaway spike for WS04-P0-01 ([ADR-0005](../../docs/adr/0005-openai-agents-sdk-behind-llm.md),
[ADR-0003](../../docs/adr/0003-host-typescript-on-bun.md)). Branch `spike/w1-host-runtime`, never merged.

## What it does

- `proxy.ts` (Bun) stands in for the host `/llm` route: it listens on a Unix socket, drops any `Authorization`
  header and forwards to `llama-server` on loopback.
- `spike.ts` runs unchanged on Bun and on Node (type stripping). `@openai/agents` 0.23.2 (0.24.0 was under the 24 h
  release-age floor) uses `OpenAIChatCompletionsModel` with a fetch over the Unix socket (Bun's `unix` option; a
  `node:http` `socketPath` shim on Node). agentd holds no key. Tracing is disabled first thing (`setTracingDisabled`).
- `--phase start`: one turn; the model calls `create_reminder`, which has `needsApproval: true`, so the run interrupts
  and `RunState.toString()` is written to disk. The tool must not have run.
- `--phase resume`: a new process loads the state with `RunState.fromString`, approves, and finishes the turn. The tool
  must run exactly once, in that process.

## Results

CI run: https://github.com/pasannissanka/personal-agent/actions/runs/50226617867 (llama.cpp b13418,
`Qwen/Qwen2.5-1.5B-Instruct-GGUF:Q4_K_M` with `--jinja`, CPU). Every runtime passes the functional checks. The jobs
show red only because the evidence step exited early (a `pkill` with no match under `bash -e`); the uploaded
artifacts below are complete and the step is fixed.

| Runtime    | OS           | start: interrupt (ms) | resume: tool ran once, new pid (ms) | model calls via socket |
| ---------- | ------------ | --------------------- | ----------------------------------- | ---------------------- |
| Bun 1.4.4  | Ubuntu 24.04 | pass (6389)           | pass (2385)                         | 2                      |
| Node 24.22 | Ubuntu 24.04 | pass (5527)           | pass (1980)                         | 2                      |
| Bun 1.4.4  | macOS 15     | pass (6802)           | pass (2169)                         | 2                      |
| Node 24.23 | macOS 15     | pass (6444)           | pass (2368)                         | 2                      |

Timings are dominated by CPU inference, so they do not separate the runtimes.

### C-20: no trace export (Linux, `strace -e connect` per process plus a `tcpdump` DNS capture)

| Run                                     | Runtime | AF_UNIX connects | non-loopback AF_INET connects | `openai` DNS lookups |
| --------------------------------------- | ------- | ---------------- | ----------------------------- | -------------------- |
| start + resume, tracing off             | Bun     | 2                | 0                             | 0                    |
| start + resume, tracing off             | Node    | 2                | 0                             | 0                    |
| negative control, tracing on + fake key | Bun     | 3                | 8 (port 443, Cloudflare)      | 12                   |
| negative control, tracing on + fake key | Node    | 3                | 5                             | 8                    |

The control proves the capture sees a trace export when one happens, so the zeros above are evidence, not silence.

### Local

Windows 11, Bun 1.4.4, Ollama `llama3.2:3b` as a stand-in for llama-server: start and resume pass
(`evidence-local-bun-*.json`). Node on Windows cannot connect: its `socketPath` targets named pipes, not AF_UNIX
(`EACCES`), while Bun connects to AF_UNIX sockets.

## Findings

1. **Resume re-runs an approved tool after a crash.** A resume that ran the tool and then failed on the next model call
   left the saved state unchanged; resuming again ran the tool a second time. The host must record tool execution by
   call ID (or tools must be idempotent) before a resume is retried. Relevant to C-13 and WS02 approvals.
2. **Bun and Node both meet every acceptance check** on Linux and macOS.

## Recommendation for ADR-0005 (handed to WS00-P0-02)

Run agentd on **Bun**. Both runtimes pass, so the tie-breakers decide: one runtime and one `bun build --compile`
pipeline with hostd (ADR-0003), native Unix-socket `fetch` with no shim, and AF_UNIX on Windows where Node only offers
named pipes. Node stays a verified fallback: the same `spike.ts` passes on it unchanged, so risk R2 has a cheap exit.
Not yet tested: agentd as a compiled binary, and agentd under hn-jail (P1).
