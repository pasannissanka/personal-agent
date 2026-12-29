# hostd on Windows

Owner: WS10. A task starts hostd when you log in, as your own user and without an administrator ([ADR-0054](../adr/README.md#adr-0054)). hostd goes on while the screen is locked. When you log out Windows ends it at once, like a power cut. For work on the node itself, [dev-setup](../guides/dev-setup.md#running-hostd-with-real-agents-windows) installs it from a checkout.

## The installer

`home-node_<version>_x64_unsigned-test-build_setup.exe` holds the desktop app and the node, for the current user and without an administrator. It is an unsigned test build ([how to build it](../../apps/desktop/README.md#the-installers)), so Windows warns before it opens.

- hostd starts at the end, and then at each logon. Next, choose the models with `hn.exe setup`.
- A newer version goes beside the old one. hostd goes on, and takes the new version at its next start. When that does not start, hostd [goes back by itself](rollback.md#a-node-that-goes-back-by-itself). Once the new version has run, only it and the one before it are kept. Whether it starts at the logon stays as you had set it.
- Over an older version, the window offers to remove that first. Leave it at "Do not uninstall": removing also takes the older version of the node away, though never your data.
- An older version than the newest one is refused, because it could not open the database. To go back, remove Home Node first.
- Remove it under Settings, Apps. That stops hostd and takes the programs and the task away. The data stays in `%USERPROFILE%\.homenode`, or where `HN_DATA_DIR` says, and the last window names the folder.
- The app needs the WebView2 runtime, which Windows 11 has. Where it is missing, the installer downloads it from Microsoft.
- With `/S` it asks nothing. It ends with 0, or with another code when nothing or not all was installed.

## The files

The app is in `%LOCALAPPDATA%\Home Node`. The node is in `%LOCALAPPDATA%\Programs\Home Node`:

| File                  | What                                                                                             |
| --------------------- | ------------------------------------------------------------------------------------------------ |
| `versions\<version>\` | A complete version, which never changes                                                          |
| `starter.exe`         | Runs hostd of the newest version that works, without a window, and starts it again after a crash |
| `hn.exe`              | `hn` of the same version, for a terminal                                                         |
| `hostd.log`           | What hostd and the starter say: codes, no content (C-26). `hostd.old.log` is the one before it   |

The task is called `Home Node <your user name>`. The starter holds hostd and every agent in a Windows job object, so they all end with it (C-06).

Any program of yours can replace these files or the task. ADR-0046 and ADR-0054 accept that: such a program can already read your files.

## Start and stop

```powershell
Start-ScheduledTask "Home Node $env:USERNAME"
& "$env:LOCALAPPDATA\Programs\Home Node\hn.exe" stop
```

`hn stop` ends hostd in order and waits for it. `Stop-ScheduledTask` ends it at once, as a logout does: the database survives that, but a run that goes on is lost. To keep hostd from starting at the logon, disable the task.

Another data directory needs `HN_DATA_DIR` as a variable of your user: `setx HN_DATA_DIR <folder>`, then log in again.

## The node key

It is in the Windows Credential Manager, on this machine only ([ADR-0037](../adr/README.md#adr-0037)). It stays there over a restart and is open whenever you are logged in.

## When it does not run

`(Get-ScheduledTaskInfo "Home Node $env:USERNAME").LastTaskResult` shows the exit code, and the end of `hostd.log` says more.

| Code     | Meaning                                                                                                                                                   |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0`      | You stopped it                                                                                                                                            |
| `78`     | A wrong setting, a data directory that hostd cannot use, or no complete version. It is not started again. Mend it, then start                             |
| `1`      | It failed 5 times within 5 minutes, and the starter gave up, or the starter itself could not work. A crash now and then is always followed by a new start |
| `267009` | It is running                                                                                                                                             |
