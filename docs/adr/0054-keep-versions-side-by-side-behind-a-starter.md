---
id: ADR-0054
title: Keep versions side by side and let a small starter choose the one that runs
status: Accepted
date: 2026-12-27
deciders: [maintainer]
source: WS10-P2-01
supersedes: []
constraints: [C-06, C-07, C-21, C-22]
tags: [deployment, updates, desktop, windows, linux]
decision: The installer only adds a complete version beside the old one. A small starter outside both chooses which one runs and goes back when the new one fails. systemd starts it on Linux, a task at logon on Windows. This replaces the Windows Service of ADR-0020 and says who goes back in ADR-0024.
---

# ADR-0054: Keep versions side by side and let a small starter choose the one that runs

## Context

[ADR-0020](0020-node-runs-as-os-service.md) wants `hostd` as a Windows Service, but `hostd` must run as the user's own account ([ADR-0046](0046-local-clients-on-a-socket-in-the-data-directory.md)). [ADR-0024](0024-signed-releases-and-updates.md) wants a failed update to go back by itself, and [ADR-0048](0048-snapshot-the-database-before-a-migration.md) does so for the database only. The Tauri updater installs a package and knows nothing of a service that fails afterwards, and a server has no tray. A trial on Windows Server 2025 and Ubuntu 24.04 runners, with a standard user, compared the ways to start.

| On Windows                      | Set up without an administrator | Password kept       | Reads the key store | Runs without a login | Restarts after a crash  |
| ------------------------------- | ------------------------------- | ------------------- | ------------------- | -------------------- | ----------------------- |
| Task at logon                   | Yes                             | No                  | Yes                 | No                   | No, although it was set |
| Task without a login (S4U)      | No                              | No                  | Not tested          | Not tested           | Not tested              |
| Per-user service                | No                              | No                  | Yes                 | No                   | Not tested              |
| Service with the user's account | No                              | **Yes, by Windows** | Yes                 | Yes                  | Not tested              |
| `Run` key in the registry       | Yes                             | No                  | Yes                 | No                   | It has no such setting  |

## Decision

A version is a folder that never changes, and a small program outside these folders, the **starter**, chooses the one that runs.

**Files**

- Each version lies in `versions/<version>/` with all its programs and a manifest of hashes. The installer fills a folder with a temporary name, checks the hashes and then renames it. Only a renamed folder is ever started. `hostd` takes `hn-jail`, `agentd` and `engined` from its own folder.
- **Linux:** `/usr/lib/homenode`, owned by root, from a `.deb`. The AppArmor profile that lets `hn-jail` make user namespaces names a path, so the user's programs must not be able to write there. The package's script puts the version in place, so that `dpkg` does not remove the old one.
- **Windows:** `%LOCALAPPDATA%\Programs\Home Node`, for the current user, without an administrator. Windows lets nobody overwrite a program that runs, but a new folder beside it works.
- The version that runs and the one before it are kept. An older one goes only when the newest is marked good.

**Replacing.** The installer is the only one that adds files: started by the Tauri updater (C-22), by the user, or by `dpkg` on a server. On Linux each update asks for the administrator's password, as the updater runs `dpkg` through `pkexec`. The installer refuses a version older than the newest one there. It never switches anything.

**Choosing and going back**

- The starter takes the newest complete version that is not marked as failed. The marks are in a small file in the data directory, replaced by renaming, because each user has their own database.
- Before the first start of a new version, the starter runs it once with a check that opens no user data: the hashes, the programs and the libraries. A version that cannot run on this machine fails here, before the database is touched.
- The starter counts each start of a version that is not good yet. `hostd` marks its version good when it serves local clients, and failed when it ends with `store.rolled_back`. After three starts without either mark the version counts as failed. A wrong setting is not counted.
- With a failed version, the starter takes the one before, once. If that one does not start either, it stops and leaves both codes for `hn status` and the tray. A failed version is not tried again; a newer one is.
- A version that is good is never left. After a migration the previous one could not open the database (`store.schema_newer`), so a fault that shows later needs a newer version ([rollback](../ops/rollback.md)).

**Starting**

- **Linux:** a systemd user unit with `Delegate=`. The starter replaces itself with `hostd`, since that must be alone in its cgroup ([ADR-0041](0041-jail-and-cgroup-instead-of-os-user.md)). systemd restarts it after a crash, a limited number of times, and not after a wrong setting.
- **Windows:** a task at the user's logon, registered by the user. This replaces the Windows Service of ADR-0020. The starter has no window, stays as the parent, and restarts `hostd` by the same rules. It holds `hostd` in a job object: in the trial, ending the task ended only the starter and left the program behind.
- The tray starts and stops through systemd or the task. It is never the parent.
- **macOS** gets the same folders and starter with a launchd agent in step B. **Docker** has one version and no starter: going back is starting the previous image.

**When nobody is logged in**

| System  | What runs                                                                                                                                                                                                                                                     |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Linux   | Nothing, unless the user switches on lingering. The keyring is locked without a login (in the trial `Bun.secrets` could not use libsecret at all), so the node key must then come from a systemd credential or, by the user's choice, the key file (ADR-0037) |
| Windows | Nothing. `hostd` starts at the login, goes on while the screen is locked, and ends at the logout                                                                                                                                                              |
| Docker  | The container, always                                                                                                                                                                                                                                         |

## Options considered

| Option                                   | Pros                                          | Cons                                                                                             | Why not                                                                      |
| ---------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| Folders and a starter (chosen)           | Works without a tray; the same on each system | One more program to ship, which must read the marks of every version                             | —                                                                            |
| The tray or the updater goes back        | No extra program                              | Nobody goes back on a server, or when the tray is closed or broken itself                        | A node could stay dead with nobody at the machine                            |
| `hostd` replaces itself                  | One program less                              | A version that cannot start cannot go back                                                       | Fails where it is needed                                                     |
| One folder, with a backup of the old one | Less disk space                               | A power cut can leave a mix; a running program cannot be overwritten on Windows                  | Not atomic (ADR-0024)                                                        |
| Windows Service with the user's account  | Runs before the login                         | Windows keeps the user's password, and the service fails when it changes. Needs an administrator | A password for a home computer that its user logs in to anyway               |
| Per-user service on Windows              | A real service, no password                   | Needs an administrator, and starts for every account of the machine                              | A better fit when we install for the whole machine                           |
| `Run` key on Windows                     | One line                                      | Nothing to start or stop with; came about 10 seconds after the task in the trial                 | The task does the same and can be controlled                                 |
| AppImage or a user folder on Linux       | Updates without a password                    | The AppArmor profile would name a place where any program of the user can put its own            | Would open user namespaces, which Ubuntu closes on purpose, to every program |

## Consequences

- **Easier:** a power cut leaves the old folder whole. No administrator on Windows, and going back needs no network.
- **Harder:** two versions take twice the space. The format of the marks must stay readable for older starters. On Linux, every user of the machine shares the versions.
- **Debt accepted:** a new version that migrates the database, marks it good and then cannot serve leaves nothing to go back to. The check before the first start makes that rare, and WS10-P2-10 has to keep the time between the two marks short. No brief on a Windows machine that restarted at night until the user logs in. On Windows any program of the user can replace `hostd` in its folder, or its task; ADR-0046 already accepts what such a program can do. The same program can make the starter run the previous version, but none that is not installed. The runner is a server; Windows 11 is not tested.
- **Follow-up:** WS10-P2-02 (folder, manifest, check without user data), WS02-P2-06 (exit codes), WS10-P2-03 and WS10-P2-04 (starter, unit, task, job object), WS10-P2-08 (installers), WS10-P2-09 (updater), WS10-P2-10 (marks and going back, with a test that stops at each step). WS10-P2-04 also checks that the Windows jail works inside the job object.

## Revisit when

Users ask for a Windows node that runs without a login, we install on Windows for the whole machine, or a release for a Linux without `.deb` packages is planned.

## Links

[13-deployment](../architecture/13-deployment.md) · [rollback runbook](../ops/rollback.md) · [ADR-0037](0037-vault-key-in-keychain.md) · trial: [Windows](https://github.com/pasannissanka/personal-agent/actions/runs/52155870421), [Linux](https://github.com/pasannissanka/personal-agent/actions/runs/52135292462), code in `spike/start` on the branch `claude/ws10-p2-01-start-trial-1798387664`, never merged · [who may register a task](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-tsch/d90eccec-83e9-450c-b144-17633c47be9a) · [per-user services](https://learn.microsoft.com/en-us/windows/application-management/per-user-services-in-windows) · [logon types of a task](https://learn.microsoft.com/en-us/windows/desktop/api/taskschd/ne-taskschd-task_logon_type) · [Tauri updater 2.14.1](https://docs.rs/crate/tauri-plugin-updater/2.14.1/source/src/updater.rs)
