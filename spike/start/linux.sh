# A starter that execs hostd under a systemd user unit, and goes back when a version ends with "rolled back".
set -u
t=$HOME/hn-trial; mkdir -p "$t"/versions/{1,2} "$t/state" ~/.config/systemd/user
sudo loginctl enable-linger "$USER"; export XDG_RUNTIME_DIR=/run/user/$(id -u); sleep 2
systemctl --version | head -1
bun build --compile spike/start/probe.ts --outfile "$t/probe" >/dev/null
cat > "$t/start" <<'S'
#!/bin/bash
t=$HOME/hn-trial
for v in $(ls "$t/versions" | sort -rn); do [ -e "$t/state/failed-$v" ] || break; done
echo "$v" > "$t/state/trying"; echo "start version $v" >> "$t/log"
exec "$t/versions/$v/hostd"
S
cat > "$t/ended" <<'S'
#!/bin/bash
t=$HOME/hn-trial; v=$(cat "$t/state/trying")
echo "version $v ended: result=${SERVICE_RESULT:-} code=${EXIT_CODE:-} status=${EXIT_STATUS:-}" >> "$t/log"
if [ "${EXIT_STATUS:-}" = 75 ]; then touch "$t/state/failed-$v"; fi
S
printf '#!/bin/bash\nexec sleep 600\n' > "$t/versions/1/hostd"
printf '#!/bin/bash\nexit 75\n' > "$t/versions/2/hostd"
chmod +x "$t"/start "$t"/ended "$t"/versions/*/hostd
unit() { cat > ~/.config/systemd/user/$1.service <<U
[Unit]
StartLimitIntervalSec=60
StartLimitBurst=4
[Service]
ExecStart=$2
ExecStopPost=$t/ended
Restart=on-failure
RestartSec=1
RestartPreventExitStatus=78
Delegate=cpu memory pids
[Install]
WantedBy=default.target
U
}
unit hn "$t/start"; unit crash "/bin/bash -c 'exit 1'"; unit setting "/bin/bash -c 'exit 78'"
unit key "$t/probe systemd-lingering $t/log stay"
systemctl --user daemon-reload
echo "=== version 2 ends with 75"; systemctl --user start hn; sleep 6; cat "$t/log"; : > "$t/log"
systemctl --user show hn -p ActiveState -p NRestarts -p MainPID -p ControlGroup
echo "processes in its cgroup: $(cat /sys/fs/cgroup"$(systemctl --user show hn -p ControlGroup --value)"/cgroup.procs | wc -l)"
echo "=== exit 1"; systemctl --user start crash; sleep 10; systemctl --user show crash -p ActiveState -p Result -p NRestarts
echo "=== exit 78"; systemctl --user start setting; sleep 4; systemctl --user show setting -p ActiveState -p Result -p NRestarts
: > "$t/log"; echo "=== key store without a login"; systemctl --user start key; sleep 12; cat "$t/log"
sudo apt-get install -qq -y gnome-keyring libsecret-1-0 dbus-user-session >/dev/null 2>&1; systemctl --user stop key; : > "$t/log"
echo "=== with gnome-keyring installed, never unlocked"; systemctl --user start key; sleep 14; cat "$t/log"
echo "=== can a user unit see who is logged in"; loginctl list-sessions; loginctl show-user "$USER" -p Linger -p State
