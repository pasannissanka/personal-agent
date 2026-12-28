#!/bin/sh
# What tini starts in the container: divides the container's cgroup and becomes hostd (ADR-0041).
#
# hostd must be alone in its cgroup. So tini goes into `init`, where Docker then also puts what `docker exec` starts,
# and hostd gets `node`. Without a writable cgroup nothing happens here, and hostd says that no agent can start.
set -eu
top=/sys/fs/cgroup
if [ -w "$top/cgroup.procs" ] && [ -w "$top/cgroup.subtree_control" ]; then
  mkdir -p "$top/init" "$top/node"
  echo "$PPID" > "$top/init/cgroup.procs"
  echo "$$" > "$top/node/cgroup.procs"
  echo "+memory +pids +cpu" > "$top/cgroup.subtree_control"
fi
exec /usr/lib/homenode/hostd "$@"
