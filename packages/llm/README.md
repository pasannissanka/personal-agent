# @hn/llm

Model provider abstraction (OpenAI Agents SDK behind it), tiers and routing, recorded-response provider.

Zone: runtime · Workstream: WS04 · Status: in use from P1.

```ts
const llm = new GatewayProvider({ socketPath, routing }); // tests: new ReplayProvider({ routing, cassettes })
const agent = new Agent({ name: "main", model: llm.model("main_agent", { run: handle }) });
```

A caller names a job, never a model. The model tries the job's tier and then its own fallback list; when none can take
the call it throws `llm.queued`. In tests, call `replay.finish()` at the end: it throws the first cassette miss even if
the code under test swallowed it.

On the wire, each call is an OpenAI-compatible `POST /llm/v1/chat/completions` on the child's own socket with
`x-hn-job`, `x-hn-tier` and `x-hn-run` (the run-scope handle). These only advise: the host decides and attaches the key.

See [AGENTS.md](AGENTS.md) for boundaries and invariants.
