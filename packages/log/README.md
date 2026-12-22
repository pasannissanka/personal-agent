# @hn/log

Structured logger and `Redacted<T>`; zero dependencies.

Zone: shared · Workstream: WS02 · Status: active.

```ts
const log = createLogger({ sink: (line) => process.stderr.write(`${line}\n`), now: Date.now });
const run = log.child({ run_id });
run.info("store.opened", { duration_ms: 12 });
// {"time":"…","level":"info","event":"store.opened","run_id":"01…","duration_ms":12}

const token = redact(secret); // String(token) and JSON.stringify(token) give "[redacted]"
use(token.reveal());
```

There is no message field. An event is an `area.reason` code, and only the fields in `LogFields` are written. Anything
else is dropped, and the line shows how many fields were dropped (`dropped`), never which.

See [AGENTS.md](AGENTS.md) for boundaries and invariants.
