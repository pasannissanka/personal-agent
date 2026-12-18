# P0-SPK-a2: keychain round trip from a compiled Bun binary

Throwaway spike for WS02-P0-02 ([ADR-0003](../../docs/adr/0003-host-typescript-on-bun.md)). Branch
`spike/w1-host-runtime`, never merged.

`spike.ts`, compiled with `bun build --compile`, round-trips a 32-byte hex DB key with a non-ASCII suffix through
`Bun.secrets`: write, read, overwrite, delete, then read returns null. On failure it deletes the test secret.
`--fallback-file <dir>` runs the headless fallback: a key from `$CREDENTIALS_DIRECTORY/hn-db-key` (systemd
`LoadCredential`), then `/run/secrets/hn-db-key` (Docker secret), else a generated key file created 0600 in a 0700 dir.

```sh
bun build --compile spike.ts --outfile dist/spike-a2
./dist/spike-a2                       # OS keychain
./dist/spike-a2 --fallback-file ./data
```

## Results

CI run (all pass): https://github.com/pasannissanka/personal-agent/actions/runs/50224298539 (Bun 1.4.4).

| Environment                     | Backend                   | Result | write / read / overwrite / delete (ms)                |
| ------------------------------- | ------------------------- | ------ | ----------------------------------------------------- |
| macOS 15 (arm64)                | Keychain                  | pass   | 15 / 4 / 14 / 6                                       |
| Windows Server 2025 (x64)       | Credential Manager        | pass   | 25 / 1 / 11 / 1                                       |
| Ubuntu 24.04 with libsecret     | gnome-keyring over D-Bus  | pass   | 17 / 1 / 7 / 29                                       |
| Docker `ubuntu:24.04`, headless | Bun.secrets               | fail   | `ERR_SECRETS_PLATFORM_ERROR: libsecret not available` |
| Docker `ubuntu:24.04`, headless | generated 0600 key file   | pass   | mode 600 checked                                      |
| Docker `ubuntu:24.04`, headless | Docker secret (read-only) | pass   | mode 600 checked                                      |

Local Windows 11 x64: Credential Manager pass (7 / 2 / 3 / 2 ms), nothing left in `cmdkey /list`.

## Headless fallback (proposal for the ADR, not yet decided)

`Bun.secrets` fails fast and typed (`ERR_SECRETS_PLATFORM_ERROR`) when libsecret is missing, so the host can detect it and
fall back without guessing. Proposed order: OS keychain, then an operator-provided credential (`LoadCredential` or a
Docker secret), then a generated key file 0600 in the data dir with a startup warning. Unlocking gnome-keyring
headless needs its own password, which only moves the secret, so it is not a fallback.
