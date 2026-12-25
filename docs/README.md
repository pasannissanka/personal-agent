# Documentation index

Find what you need by what you want to do. Folders are described once here; each has its own README or index where it matters.

## I want to ...

| I want to ...                                              | Read                                                                                     |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Understand what the product is and who it is for           | [design/](design/) (`product.md`, `privacy.md`)                                          |
| See how the system is built                                | [architecture/](architecture/README.md), starting with `01-trust-zones-and-processes.md` |
| Learn the rules that must never be broken                  | [../CONSTRAINTS.md](../CONSTRAINTS.md) (C-01 to C-30)                                    |
| Understand the threat model, sandbox and data handling     | [security/](security/); report a vulnerability via [../SECURITY.md](../SECURITY.md)      |
| Find out why something was decided                         | [adr/](adr/README.md) (index of all ADRs)                                                |
| Write a new ADR                                            | [adr/0000-template.md](adr/0000-template.md)                                             |
| Know what ships in v1, v1.1 and v2                         | [plan/roadmap.md](plan/roadmap.md)                                                       |
| See what is being built now, and in which order            | [plan/accelerated-plan.md](plan/accelerated-plan.md)                                     |
| See the original order of build steps                      | [plan/implementation-steps.md](plan/implementation-steps.md)                             |
| Check the current phase and next task                      | [plan/STATUS.md](plan/STATUS.md)                                                         |
| Pick up a task or see who owns what                        | [workstreams/](workstreams/) (one file per workstream, task IDs `WSnn-Pn-kk`)            |
| Set up a dev machine and run things                        | [dev/](dev/)                                                                             |
| Do a specific job (change a prompt, add a pack, and so on) | [guides/](guides/)                                                                       |
| Release, roll back, rotate keys or triage nightly failures | [ops/](ops/) (`release.md`, `rollback.md`, `signing-keys.md`, `nightly-triage.md`)       |
| Look up a term                                             | [glossary.md](glossary.md)                                                               |
| Work as or with a coding agent                             | [../AGENTS.md](../AGENTS.md) (all agents), [../CLAUDE.md](../CLAUDE.md) (Claude Code)    |
| Contribute a change                                        | [../CONTRIBUTING.md](../CONTRIBUTING.md)                                                 |

## Conventions

- Architecture docs state the current target design and open with a `Status:` line. Reasons live in ADRs, invariants in CONSTRAINTS.md.
- Scope lives only in [plan/roadmap.md](plan/roadmap.md); other docs link to it.
- If a doc and the code disagree, fix the doc in the same PR.
