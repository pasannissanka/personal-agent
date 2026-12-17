/**
 * @hn/agentd: agentd: the jailed agent runtime process. Runs the loop, talks to hostd over one socket; src/import is the v1.1 jailed skill import worker.
 * Zone: runtime · Workstream: WS04 · Constraints: C-01, C-06, C-09, C-11, C-24, C-30
 * Architecture: docs/architecture/02-harness.md
 */
export const PACKAGE_NAME = "@hn/agentd" as const;
