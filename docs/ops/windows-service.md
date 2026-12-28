# hostd on Windows

Owner: WS10. A task starts hostd when you log in, as your own user and without an administrator ([ADR-0054](../adr/README.md#adr-0054)). hostd goes on while the screen is locked. When you log out Windows ends it at once, like a power cut. Until there is an installer, [dev-setup](../guides/dev-setup.md#running-hostd-with-real-agents-windows) says how to install it.

Everything is in `%LOCALAPPDATA%\Programs\Home Node`:

| File                  | What                                                                                           |
| --------------------- | ---------------------------------------------------------------------------------------------- |
| `versions\<version>\` | A complete version, which never changes                                                        |
| `starter.exe`         | Runs hostd of the newest version, without a window, and starts it again after a crash          |
| `hn.exe`              | `hn` of the same version, for a terminal                                                       |
| `hostd.log`           | What hostd and the starter say: codes, no content (C-26). `hostd.old.log` is the one before it |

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
