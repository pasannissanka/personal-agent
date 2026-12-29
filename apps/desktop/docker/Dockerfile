# hostd with its agents in a container (ADR-0041, ADR-0054). docs/ops/docker.md says how to build and start it, and
# which rights it needs. It holds a bundle from bundle/build.sh, which was built on the same Ubuntu.
FROM ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09

# bubblewrap for the jail, tini to end and collect processes, certificates for hostd's calls to a model provider.
# No program may give rights to its caller: the jail works without that.
RUN apt-get update -q \
  && apt-get install -qy --no-install-recommends bubblewrap ca-certificates tini \
  && rm -rf /var/lib/apt/lists/* \
  && find / -xdev -type f -perm /6000 -exec chmod ug-s {} +

# A fixed number, because the file with the node key must belong to it on the host.
RUN useradd --uid 10001 --user-group --create-home --home-dir /home/homenode --shell /usr/sbin/nologin homenode \
  && install -d -o homenode -g homenode -m 0700 /data

# Everything of Home Node belongs to root, so no agent and not even hostd can change it. AppArmor trusts this path.
COPY --from=bundle --chown=0:0 / /usr/lib/homenode/
COPY --chown=0:0 --chmod=0755 start.sh /usr/lib/homenode/start
RUN ln -s /usr/lib/homenode/hn /usr/bin/hn

ENV HN_DATA_DIR=/data
VOLUME /data
USER homenode
WORKDIR /
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/lib/homenode/start"]
