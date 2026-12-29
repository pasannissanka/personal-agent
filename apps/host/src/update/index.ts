/**
 * hostd module `update`: what this version tells the starter, so that a version that fails is left for the one before it
 * (ADR-0054). The starters are in apps/desktop/service. Owning workstream: WS10. Constraints: C-22, C-26.
 * Architecture: docs/architecture/13-deployment.md (see CONSTRAINTS.md for rules).
 */
export { checkFiles } from "./files";
export { failedVersion, installedVersion, StartMarks } from "./marks";
