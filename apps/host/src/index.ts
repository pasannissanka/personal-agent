/**
 * @hn/host: hostd: harness kernel plus store, vault, registry, egress, scheduler, launcher, node MCP server, MCP client, transport, bundle, update, CLI. The only process holding secrets, the DB and the network.
 * Zone: trusted-host · Workstream: WS02 · Constraints: C-02, C-03, C-05, C-06, C-07, C-12, C-24, C-30
 * Architecture: docs/architecture/01-trust-zones-and-processes.md
 */
export const PACKAGE_NAME = "@hn/host" as const;
