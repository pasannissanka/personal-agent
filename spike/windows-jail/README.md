# Windows jail trial (WS03-P2-02)

Throwaway code for OQ-08. This branch is never merged; ADR-0052 holds the results. `crates/hn-jail` is untouched and
still refuses to start a child on Windows (C-07).

`src/jail.rs` starts a child in four ways, `src/probe.rs` is what the child tries, `src/main.rs` runs both and also the
limits, and `run.ps1` prepares a throwaway machine as an administrator. Run it only on such a machine.
