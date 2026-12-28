# Home Node in Docker

Owner: WS10. For a NAS or a home server. There is no image to download: you build it from a [bundle](../../apps/desktop/README.md#the-node-bundle), and nothing of this repository pushes one. The files are in [`apps/desktop/docker`](../../apps/desktop/docker).

| Needs        | Why                                                                                                                   |
| ------------ | --------------------------------------------------------------------------------------------------------------------- |
| Linux 6.7    | The jail needs Landlock with network rules. The host's kernel counts, not the image                                   |
| cgroup v2    | The limits of each agent ([ADR-0041](../adr/README.md#adr-0041))                                                      |
| Docker 28    | The first with `writable-cgroups`. Rootless Docker and user namespaces for containers (`userns-remap`) are not tested |
| AppArmor 4   | Only where the host uses AppArmor, as Ubuntu 24.04 and Debian 13 do. Without AppArmor nothing here is tested          |
| x64 or arm64 | The bundle is for the machine that built it, so build on the same kind                                                |

## Install

```sh
sudo crates/engined/install-ortools.sh
pnpm --filter @hn/desktop bundle
cd apps/desktop
docker build --build-context bundle="$(echo dist/*)" -t homenode:local docker

# The node key, once only. Without it the database cannot be read, so keep a copy, but not beside a backup of the data.
sudo install -d -m 0755 /etc/homenode
sudo sh -c 'set -C; umask 077; openssl rand -hex 32 > /etc/homenode/hn-node-key'
sudo chown 10001:10001 /etc/homenode/hn-node-key
sudo chmod 0400 /etc/homenode/hn-node-key

# With AppArmor. In /etc/apparmor.d it is loaded again after a restart of the host.
sudo install -m 0644 docker/apparmor /etc/apparmor.d/homenode-container
sudo apparmor_parser -r /etc/apparmor.d/homenode-container

cd docker
docker compose run --rm homenode setup     # the models and the key of a provider
docker compose up -d
docker compose exec homenode hn status     # "agents: can start here"
docker compose exec homenode hn ask "What can you do?"
```

`/etc/homenode/hn-node-key` reaches the container as a file in `/run/secrets`, never in the image, on a command line or in the environment (C-21, [ADR-0037](../adr/README.md#adr-0037)). 10001 is `homenode` in the image. Check with `getent passwd 10001` that nobody on the host has this number: that user could read the key.

hostd runs as `homenode`, not as root, and nothing listens on the network: `hn` runs in the container and uses the socket in the data directory ([ADR-0046](../adr/README.md#adr-0046)). Whoever may use Docker on the host is as good as root there, and so has access to all of this.

A model server on the host itself is not reachable at `127.0.0.1` from the container. Run it in a container and give hostd its network with `network_mode: "container:<name>"`. That container sees what must not leave the node, and has a way out of its own, so take one that you trust.

## The rights

`compose.yaml` takes away every capability and writing to the image, and the image has no setuid program. Then `compose.yaml` gives back what the jail needs. Never add `--privileged`, a capability such as `SYS_ADMIN`, `seccomp=unconfined`, `apparmor=unconfined` or the Docker socket: each opens far more, and none is needed.

| Right                                        | What the jail does with it                                                                             | What it opens                                                                                                                                                                                                                | Without it            |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| `writable-cgroups=true`                      | Makes a cgroup for each agent, limits memory, processes and processor time, and ends all of it at once | hostd can make groups inside the container's own and limit them. With `cgroup: private` it sees no other container                                                                                                           | `launcher.no_limits`  |
| `seccomp.json`: `clone` for a user namespace | bubblewrap makes the namespaces of an agent                                                            | More of the kernel for whoever may make a namespace: inside it, code meets parts of the kernel that otherwise only root reaches                                                                                              | `jail.userns_blocked` |
| `seccomp.json`: `mount`, `umount2`           | Builds the few files that an agent sees, and removes the rest                                          | Only inside a user namespace, because homenode has no capability outside one                                                                                                                                                 | `jail.userns_blocked` |
| `seccomp.json`: `pivot_root`                 | Makes these files the root of the agent                                                                | As `mount`                                                                                                                                                                                                                   | `jail.userns_blocked` |
| `apparmor=homenode_container`                | Lets bubblewrap mount and, on Ubuntu, make the namespace                                               | Only for bubblewrap that `hn-jail` started. hostd and the rest of the container get neither, and what bubblewrap starts has no capability. On a host without AppArmor this second lock is missing, and seccomp alone decides | `jail.userns_blocked` |

- An agent cannot use any of this: its own seccomp filter inside the jail forbids the calls, and it has no way to the cgroup files ([hn-jail](../../crates/hn-jail/README.md)).
- `seccomp.json` is Docker's own profile (moby/profiles, `seccomp/v0.3.0`) with these four calls. `docker.test.ts` compares it. When Docker's profile changes, take the new one and add the four again.
- The container does not set `no-new-privileges`. With it, AppArmor cannot change from the profile of hostd to that of the jail, and no agent starts (`launcher.no_status`). On a host without AppArmor it might work, which is not tested. No program in the image gives rights to its caller.
- Every night the image is built and started for x64 and arm64 on Ubuntu. The test takes away one right after the other, and each time hostd must run, start no agent and give the code above (C-07).

## When no agent starts

`docker compose exec homenode hn status` names the code. What it says about "the service homenode" is for an installation without Docker.

| Code                                                 | Look at                                                            |
| ---------------------------------------------------- | ------------------------------------------------------------------ |
| `launcher.no_limits`                                 | cgroup v2 (`docker info`), Docker 28, `writable-cgroups=true`      |
| `jail.userns_blocked`, `jail.bwrap_failed`           | Both profiles. `sudo dmesg` on the host shows what AppArmor denied |
| `launcher.no_status`                                 | `no-new-privileges` is set, on the container or for all of Docker  |
| `jail.landlock_too_old`, `jail.landlock_unavailable` | The kernel of the host                                             |
| `vault.key_missing`, `vault.key_invalid`             | The owner, the mode and the content of `/etc/homenode/hn-node-key` |

## A new version, and back

There is one version in an image and no starter ([ADR-0054](../adr/README.md#adr-0054)). Build the new image under a new tag with `--pull --no-cache`, so that bubblewrap is new too, name it in `compose.yaml`, and `docker compose up -d`. Keep the previous image. When the new one ends with `store.rolled_back`, the database is as before. `docker compose stop` at once, because Docker would try it again and again, and start the previous image.

The data is in the volume `homenode_data`. Docker starts hostd again with the host and whenever it ends, also after `hn stop` or for a wrong setting. Only `docker compose stop` keeps it down, and `docker compose logs` says why it ended. `docker compose down` keeps the data, `docker compose down -v` deletes it.
