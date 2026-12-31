---
id: ADR-0055
title: Change the setup over the local endpoint, and enter the key in a window of its own
status: Accepted
date: 2026-12-31
deciders: [maintainer]
source: WS01-P3-03
supersedes: []
constraints: [C-01, C-03, C-04, C-09, C-13, C-15, C-21, C-26]
tags: [ipc, setup, vault, desktop, security]
decision: hostd takes a new setup and a provider's key over the local endpoint in two steps and never gives a key back. In the app only a small window of its own can change the setup.
---

# ADR-0055: Change the setup over the local endpoint, and enter the key in a window of its own

## Context

`hn setup` opens the vault itself while `hostd` is stopped, which keeps the provider's key out of the local contract. A user who has only installed the app has no terminal, and the app must not open the vault (C-01). So a key has to reach a running `hostd`. The page of the app shows text that models and strangers wrote, so the app treats it as if it could go wrong. Whoever chooses the provider's address or the local port decides who reads what the user types.

## Decision

A local client may change the setup of the models, in the two steps of [ADR-0050](0050-local-clients-may-add-permission-rules-and-agents.md), and may give a key that nobody can read back. This adds one thing to what [ADR-0046](0046-local-clients-on-a-socket-in-the-data-directory.md) lets a client do: write a secret.

- **What is in it:** what `hn setup` asks. The local model and its port, one cloud provider with its name and address, its models and prices, and both budgets. The jobs and the data class of each tier are not in it: `hostd` keeps a stricter class and the jobs that the user wrote by hand. The other jobs follow the tiers that are set up, as with `hn setup`: a provider that is added answers the user's questions from then on.
- **`setup.read`** gives the setup in force, whether a key is stored, and when the setup last changed. Never the key, a part of it, its length or a hash.
- **`setup.preview`** changes nothing and takes no key, only whether to keep, set or replace it. It says which data may go to which address, that all data, also private, goes to the program on the local port, and which model answers the user's questions before and after. It gives old and new prices and budgets, the models that no budget limits because they are free, and whether a paid check follows. Its hash covers the change, all of this, and the files on disk.
- **`setup.apply`** repeats the change with the hash, and with the key if one is to be set. `hostd` works everything out again and refuses with `changed` when the hash differs. A stored key serves only the address that it was given for.
- **The check comes first.** One small call to each server with a new address, port, model or key counts against the new budgets and what is already spent. Without a budget no paid call is made, and the answer says that the setup is unchecked. A check shows that something answers like a model, not who it is. Until it passes, the new key is only in memory; after a failure the old setup stays, and nothing of the new one is stored. One change runs at a time.
- **In the app, a small window makes the change.** It has a small page, a command and a permission of its own. It shows no text of a model or a record, takes nothing from the main page, and shows what `hostd` answered to the preview. The main page may only read the setup and open that window, so it never sees the key.
- **The user hears of it.** The state that `hostd` gives has the time of the last change, so the tray can point to one that the user did not make.
- **`hn setup` stays.** With a running `hostd` it uses the same requests, else it opens the vault as today.

## Options considered

No jailed child can reach the endpoint (C-09) or the files (C-01). The question is what a program can do that runs as the user, outside a jail. **Today** it can write another address for a _stored_ key into `model-providers.json`, stop `hostd` and start it again ([ADR-0047](0047-spending-windows-from-the-egress-log.md) accepts that). On Windows and most Linux desktops the keychain does not keep it from the node key either ([ADR-0037](0037-vault-key-in-keychain.md)). No option takes this away.

| Option                                                    | Pros                                                                            | Cons                                                                                        | What such a program gets beyond today                                                                                                               | Why not                                              |
| --------------------------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Write-only request, and a small window (chosen)           | No terminal. A main page that went wrong cannot see the key or change the setup | A second small page to build and test                                                       | An easy way to send the user's data to another provider or port, without a restart, and to raise budgets. Not a stored key: a new address needs one | —                                                    |
| Write-only request, sent by the main page                 | Least work, one form                                                            | A main page that went wrong could see the key, choose the address and raise the budgets     | The same                                                                                                                                            | One mistake there sends away all that the user types |
| The app stops `hostd` and answers `hn setup` for the user | No key in the contract, no new setup code                                       | Runs are cut off; the app depends on the questions and their order; still needs a safe form | Nothing                                                                                                                                             | Fragile, and every change stops the node             |
| A small window that writes the vault itself               | No key in the contract                                                          | `hostd` must stop; a second program with the vault key and the setup code                   | Nothing                                                                                                                                             | The app would hold what only `hostd` may hold (C-01) |
| Stay with `hn setup`                                      | Nothing new to protect                                                          | Needs a terminal and a stopped `hostd`                                                      | Nothing                                                                                                                                             | A user of the app alone could not set it up          |

## Consequences

- **Easier:** the app and `hn` change the setup in one way, without a restart.
- **Harder:** `hostd` must take a new setup while runs are under way. A run keeps the setup and the key that it began with, or stops with a code; then the old key is deleted, unless the user named it by hand (WS02-P3-02).
- **Debt accepted:** any program that runs as the user outside a jail can change the provider, the port, the prices and the budgets without asking anybody, as it can decide approvals (ADR-0046). The time of the last change helps the user notice, but does not stop it. A limit at the provider still protects the bill.
- **Debt accepted:** the key passes through the memory of the small window and of the app, and neither can be sure to wipe it. A main page that went wrong could draw a form that looks like the small window.
- **Never logged:** the key, the provider's name and address, model names and budgets (C-21, C-26).
- **Follow-up:** WS01-P3-03 (contract 1.4, threat model TB10), WS02-P3-02 (`hostd` and `hn setup`), WS08-P3-07 (the window and the tray).

## Revisit when

A client on another machine is to change the setup, or a second kind of secret is to be entered in the app.

## Links

[11-contracts](../architecture/11-contracts.md) · [threat model](../security/threat-model.md) · [ADR-0037](0037-vault-key-in-keychain.md) · [ADR-0046](0046-local-clients-on-a-socket-in-the-data-directory.md)
