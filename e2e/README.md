# @hn/e2e

End-to-end tests, and the scripted models that they need.

Zone: dev · Workstream: WS11 · Status: one test of the desktop app on Linux.

See [AGENTS.md](AGENTS.md) for boundaries and invariants.

| File                  | What it is                                                                                                   |
| --------------------- | ------------------------------------------------------------------------------------------------------------ |
| `plan-my-days.sh`     | Runs the exit of step A4 in the real window: shifts, a yes, a plan, a yes, Today. CI and the nightly call it |
| `src/plan-my-days.ts` | The model for it. A script with fixed calls; the times of the plan come from engined, not from here          |

The test itself is `apps/desktop/src-tauri/tests/path.rs`, because only a program with the app's own code can drive its page.
What it needs: step 10 of [dev-setup](../docs/guides/dev-setup.md#running-hostd-with-real-agents-linux-and-wsl). Android flows come with the Android app.
