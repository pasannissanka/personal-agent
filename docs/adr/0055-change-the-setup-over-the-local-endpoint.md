---
id: ADR-0055
title: Change the setup over the local endpoint, and enter the key in a window of its own
status: Proposed
date: 2026-12-31
deciders: [maintainer]
source: WS01-P3-03
supersedes: []
constraints: [C-03, C-04, C-09, C-13, C-15, C-21, C-26]
tags: [ipc, setup, vault, desktop, security]
decision: hostd takes a new setup and a provider's key over the local endpoint in two steps and never gives a key back. In the app only a small window without the page can send them.
---

# ADR-0055: Change the setup over the local endpoint, and enter the key in a window of its own

## Context

`hn setup` opens the vault itself while `hostd` is stopped, which keeps the provider's key out of the local contract. A user who has only installed the app has no terminal, and the app must not open the vault: `hostd` holds the only lock on it. So a key has to reach a running `hostd`. The page of the app shows text that models and strangers wrote, so the app treats it as if it could go wrong ([threat model](../security/threat-model.md), TB10). Who chooses the provider's address decides who reads what the user types.

## Decision

A local client may change the setup of the models, in the two steps of [ADR-0050](0050-local-clients-may-add-permission-rules-and-agents.md), and may give a key that nobody can read back.

- **What is in it:** the local server's model and port, one cloud provider with its name and address, its models and prices, and both budgets. That is what `hn setup` asks. Not in it: other secrets, the jobs, and the data class that a tier may see.
- **`setup.read`** gives the setup in force, and whether a key is stored. Never the key or a part of it, its length, or a hash.
- **`setup.preview`** changes nothing. It says which data may go to which address, whether paid calls are on, what is replaced and whether a key is needed, with a hash of all this and of the setup in force. It takes no key.
- **`setup.apply`** repeats the change with the hash, and with the key if one is needed. `hostd` works everything out again and refuses with `changed` when the hash differs. It makes one small call before the change counts. A stored key serves only the address that it was given for; a new address needs a key again.
- **Every connected client hears of a change,** with the provider's address, so the tray can tell the user about one that they did not make.
- **In the app, a small window enters the key and confirms.** It has a small page of its own: no text of a model or a record, and no code of the main page. The main page may read and preview, and open that window. The list in `bridge.rs` refuses its `setup.apply`, so the key never passes through it.
- **`hn setup` stays.** With a running `hostd` it uses the same requests, else it opens the vault as today.

## Options considered

What a program can do that runs as the user, outside a jail, is nearly the same in each row. Today it can already write another address for a stored key into `model-providers.json` and wait for a restart ([ADR-0047](0047-spending-windows-from-the-egress-log.md) accepts that). No jailed child can reach the endpoint or the files (C-09).

| Option                                              | Pros                                                                               | Cons                                                                                                        | What such a program could do                                                                                                                                 | Why not                                                         |
| --------------------------------------------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------- |
| Write-only request, and a small window (chosen)     | No terminal; a page that went wrong can neither see the key nor choose the address | A second small page to build and test                                                                       | Send the user's data to a provider of its own, at once instead of after a restart, with a key of its own. Not read a key over the endpoint. Clients are told | —                                                               |
| Write-only request, and the main page sends the key | The least work; one form                                                           | The key is in the memory of the page. A page that went wrong could choose the provider and raise the budget | The same                                                                                                                                                     | One mistake in the page would send all that the user types away |
| A small window that writes the vault itself         | No key in the contract                                                             | `hostd` must stop first; a second program with the vault key and a second copy of the setup code            | The same as today, through the files                                                                                                                         | The app would hold what only `hostd` may hold (C-01)            |
| Stay with `hn setup`                                | Nothing new to protect                                                             | Needs a terminal and a stopped `hostd`                                                                      | The same as today, through the files                                                                                                                         | A user of the app alone could not set it up                     |

## Consequences

- **Easier:** the app, `hn` and later clients change the setup in one way, without a restart.
- **Harder:** `hostd` must take a new setup while runs are under way (WS02-P3-02).
- **Debt accepted:** any program that runs as the user outside a jail can change the provider and the budgets without asking anybody, as it can decide approvals (ADR-0046). The news to the clients helps the user notice, but does not stop it. A limit at the provider still protects the bill.
- **Debt accepted:** the key passes through the memory of the small window and of the app. Neither can be sure to wipe it.
- **Follow-up:** WS01-P3-03 (contract 1.4), WS02-P3-02 (`hostd` and `hn setup`), WS08-P3-07 (the window).

## Revisit when

A client on another machine is to change the setup, or a second kind of secret is to be entered in the app.

## Links

[11-contracts](../architecture/11-contracts.md) · [threat model](../security/threat-model.md) · [ADR-0037](0037-vault-key-in-keychain.md) · [ADR-0046](0046-local-clients-on-a-socket-in-the-data-directory.md)
