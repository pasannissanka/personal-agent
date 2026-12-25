# @hn/testkit

Fakes, fixtures and cassette helpers for tests.

Zone: dev · Workstream: WS11 · Status: active.

## Boundary probe

Checks from inside a jailed child that it cannot reach a database, `~/.ssh`, a foreign socket, the network or the
keychain. It plants real targets and probes them without a jail (the control), in the child, and without a jail again:

```ts
const rows = await probeBoundary({
  control: (args) => runUnjailed(program, args), // both return what the program printed
  // Stops the child afterwards, also when it hangs.
  jailed: async (args) => probeOver(await launch({ kind: "agentd", jail, exe: program, dataDir }), args),
  targets: [{ name: "database-key", kind: "read", path: keyFile }], // optional extras
});
expect(rows.filter((row) => row.verdict !== "blocked")).toEqual([]);
```

- `PROBE_PROGRAM` is the file to start with Node or Bun. A profile that reads only its own binary, such as agentd's,
  needs `compileProbe(outfile)`; `compileProgram(source, outfile)` does the same for any program. The child writes one JSON line per target to stdout. Started
  without arguments, as the launcher does, it takes them from its host socket and answers there (`probeOver`).
- A child whose profile has no network (engined, skill scripts) gets no socket and cannot report, so the probe cannot run there through the launcher.
- The planted files prove only that one directory is hidden: the temp directory, or `root`. Call it again with `root`
  under the real home and beside the data directory.
- `outbound` is this machine's own network address, so nothing leaves it. It is no proof about IPv6, UDP or other routes.
- Nothing tries to write.
- Both runs must start the same binary, because a keychain item has an access list of its own.
- If the child runs as another OS user, file permissions alone block the planted files. Pass real paths as `targets` too.
- The keychain row is `blocked` only for an explicit access denial. It needs Bun and a keychain that works without the
  jail. On Linux a missing D-Bus variable looks the same as a jail, so there the row stays
  `unproven`: add a `connect` target for the session bus socket and assert on that row in its place.
- A killed run can leave a keychain item with the service name `Home Node boundary probe`. It holds no secret. A removal that
  the keychain does not answer is not reported.

See [AGENTS.md](AGENTS.md) for boundaries and invariants.
