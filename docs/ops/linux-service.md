# The service on Linux

Owner: WS10. hostd runs as the systemd user unit `homenode`, as your own user ([ADR-0041](../adr/README.md#adr-0041), [ADR-0054](../adr/README.md#adr-0054)). For work on the node itself, [dev-setup](../guides/dev-setup.md#running-hostd-with-real-agents-linux-and-wsl) installs it from a checkout.

## The package

The `.deb` holds the desktop app and the node. It is an unsigned test build ([how to build it](../../apps/desktop/README.md#the-installers)), for Ubuntu 24.04 or a later system with its libraries.

```sh
sudo apt install ./home-node_<version>_amd64_unsigned-test-build.deb
hn setup            # choose the models
hn status
```

- With `sudo` or `pkexec`, hostd starts at once and at each login of yours. A software centre does not say who you are, so there you start it yourself, from the tray or with `systemctl --user enable --now homenode`. Every other account has the programs too, and starts its own hostd in the same way.
- A newer package adds its version beside the old one, and `systemctl --user restart homenode` switches to it. When the new version does not start, hostd [goes back by itself](rollback.md#a-node-that-goes-back-by-itself).
- The version before the newest one stays. Older ones go with the next package, once the version before it has run for every user of the machine who has a `~/.homenode`. The package does not ask a node in another `HN_DATA_DIR`, a system account, or a user whose home is not there at that moment. They all go when the package is removed.
- An older version than the newest one is refused, because it could not open the database. To go back, remove the package first.
- `sudo apt remove home-node` stops hostd for everybody who is logged in, and takes the programs, the unit and the AppArmor profile away. The data stays in `~/.homenode`, or where `HN_DATA_DIR` says, also with `--purge`. Delete it yourself if you want to.
- apt takes `1.0.0-rc.1` for newer than `1.0.0`, so going from a preview to its release needs `--allow-downgrades`. The package itself compares them in the right order.
- Before the first start without a keyring: see [Without a login](#without-a-login).

## The files

| File                                     | What                                                                                   |
| ---------------------------------------- | -------------------------------------------------------------------------------------- |
| `/usr/lib/homenode/versions/<version>/`  | A complete version, which never changes                                                |
| `/usr/lib/homenode/package/`             | What the package brought. The same files as in `versions`, so they take no space twice |
| `/usr/lib/homenode/start`                | The starter: becomes hostd of the newest version that works. `hn` is a link to it      |
| `/usr/lib/systemd/user/homenode.service` | The unit. Your own changes go into `systemctl --user edit homenode`                    |
| `/etc/apparmor.d/homenode`               | Lets the installed `hn-jail` start a bubblewrap that may make user namespaces (C-07)   |

All of them belong to root. Never make them writable for a user: the AppArmor profile trusts the path.

The profile is narrower than Ubuntu's own `bwrap-userns-restrict`: an ordinary call of bubblewrap still gets no user namespace, and what the jail starts has no capabilities. It does not stop a program of yours that attacks `hn-jail` on purpose, for example with a debugger. Such a program could then make user namespaces, which Ubuntu otherwise blocks. It gets no way into the jail of an agent by this.

## Another data directory

`systemctl --user edit homenode`, then restart it. `hn` needs the same `HN_DATA_DIR`.

```ini
[Service]
Environment=HN_DATA_DIR=%h/another-node
```

## Without a login

The unit starts when you log in and ends when you log out. Nothing of Home Node changes that. To keep hostd running, and to start it with the machine, switch on lingering yourself:

```sh
loginctl enable-linger     # off again: loginctl disable-linger
```

All your user units then run without you. The keyring stays locked until you log in, so hostd can only start when the node key is in the key file. That is weaker ([ADR-0037](../adr/README.md#adr-0037)), and only the first `hn setup` of a data directory decides it, with `HN_NODE_KEY_PLACE=file`. A key that is in the keyring already stays there.

## When it does not run

`systemctl --user status homenode` shows the exit code, and `journalctl --user -u homenode` what hostd said.

| What you see                              | Meaning                                                                                                                                |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `status=78`                               | A wrong setting, a data directory that hostd cannot use, or no complete version. It is not started again. Mend it, then start the unit |
| `status=1`, and `start request repeated`  | It failed 5 times within 5 minutes, and systemd stopped trying. Then `systemctl --user reset-failed homenode` and start it             |
| `vault.key_unavailable`                   | The keyring is locked or missing                                                                                                       |
| `hn status`: `cannot start here (jail.…)` | hostd runs, but the jail refuses, so there is no agent (C-07). `jail.userns_blocked`: the AppArmor profile is not loaded               |

Stopping the unit, or `hn stop`, ends hostd in order, and systemd kills whatever is left in its cgroup. `install.sh --remove` does not stop a running hostd: stop and disable the unit first.
