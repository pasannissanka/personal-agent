#!/bin/sh
# What tini starts in the container: divides the container's cgroup and becomes hostd (ADR-0041).
#
# hostd must be alone in its cgroup. So all others go into `init`, where Docker then also puts what `docker exec`
# starts, and hostd gets `node`. When that fails, hostd starts all the same, and says itself that no agent can (C-07).
set -u
export LC_ALL=C
top=/sys/fs/cgroup

divide() {
  mkdir -p "$top/init" "$top/node" && echo "$$" > "$top/node/cgroup.procs" || return
  # Again, because a `docker exec` can come in between. The kernel divides only a group without processes.
  for _ in 1 2 3 4 5; do
    while read -r process; do
      # 0 is a process of the host that is just entering. Written back, it would mean this shell.
      [ "$process" = 0 ] || echo "$process" > "$top/init/cgroup.procs"
    done < "$top/cgroup.procs"
    echo "+memory +pids +cpu" > "$top/cgroup.subtree_control" && return
    sleep 0.2
  done
}

if [ -w "$top/cgroup.procs" ]; then divide 2> /dev/null; fi
# As in service/linux/start.sh: with some of Bun's own variables hostd would run other code,
# so it does not start when they cannot be removed (C-07).
names="$(env)" && names="$(printf '%s\n' "$names" | sed -n 's/^\(BUN_[A-Za-z0-9_]*\)=.*/\1/p')" || exit 78
for name in $names; do unset "$name"; done
exec /usr/lib/homenode/hostd "$@"
