# hn-jail profiles

One file per child kind, compiled into `hn-jail` and chosen by name. No file on the node and no environment
variable selects or changes one. Widening a profile needs an ADR (C-08).

The format is a strict subset of TOML: `key = "string"` and `key = ["a", "b"]`. Every key is required. An unknown
key, value or path is an error, and the child does not start (C-07).

| Key            | Meaning                                                                                                    |
| -------------- | ---------------------------------------------------------------------------------------------------------- |
| `name`         | same as the file name                                                                                      |
| `network`      | `none`, or `host-socket`: one socket to hostd, inherited already connected. Skill scripts and engined: `none` |
| `read`         | `$EXE` (the child's binary), `$SELF` (its directory), `$TMP` (its private temporary directory)             |
| `write`        | `$TMP` or `/dev/null`                                                                                      |
| `env`          | variables the child may receive (`LANG`, `TMPDIR`, `TZ`); a backend must drop all others                   |
| `linux_read`   | system paths mounted read-only; a backend skips one that the distribution does not have                    |
| `macos_code`   | system paths that can be read and mapped as code                                                           |
| `macos_read`   | system paths that can be read                                                                              |
| `macos_sysctl` | kernel values that can be read                                                                             |

A path is exact, or a whole tree when it ends in `/**`.

`__golden__/` holds each parsed profile (`.txt`) and its macOS Seatbelt text (`.sb`). After changing a profile, run
`cargo test -p hn-jail regenerate_goldens -- --ignored` and explain the diff in the PR.
