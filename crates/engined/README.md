# engined

Solver engine process: engines decide, LLMs explain (ADR-0021). It reads one `solve-request` on stdin and writes one `solve-result` on stdout.

Status: skeleton. It places the tasks one by one, required ones and high priorities first (a task that must come before another goes ahead of it), each as early as it can be. It never claims that a plan is the best one (`optimal` is false), and when a required task finds no place it answers `limit` instead of naming the conflict. CP-SAT does both, behind feature `cpsat`, off by default (WS05-P2); the feature does not compile yet.

Try it:

```sh
cargo run -q -p engined < specs/fixtures/solve-request/v0/valid/two-days-with-rules.json
```
