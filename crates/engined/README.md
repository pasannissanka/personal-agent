# engined

Solver engine process: engines decide, LLMs explain (ADR-0021). It reads one `solve-request` on stdin and writes one `solve-result` on stdout.

Status: two engines behind the same contract. The default build has the skeleton. It places the tasks one by one, required ones and high priorities first (a task that must come before another goes ahead of it), each as early as it can be. It never claims that a plan is the best one (`optimal` is false), and when a required task finds no place it answers `limit` instead of naming the conflict.

With the feature `cpsat`, off by default, it uses the CP-SAT solver of OR-Tools on Linux ([ADR-0053](../../docs/adr/README.md#adr-0053)). It finds the best plan and says so when that is proved, or names the smallest list of fixed blocks, tasks and rules that cannot all hold. It stops after a fixed number of steps and then gives the best plan that it has. A request with up to 30 tasks took 0.1 to 2.5 s, the slowest one of the largest size 13 s.

Try it:

```sh
cargo run -q -p engined < specs/fixtures/solve-request/v0/valid/two-days-with-rules.json

sudo crates/engined/install-ortools.sh   # once: OR-Tools under /usr/lib/homenode, with a checked hash
cargo run -q -p engined --features cpsat < specs/fixtures/solve-request/v0/valid/two-days-with-rules.json
```
