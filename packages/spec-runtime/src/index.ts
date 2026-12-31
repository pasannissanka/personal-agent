/**
 * @hn/spec-runtime: Pure evaluation of spec expressions and state transitions shared by host and client.
 * Zone: shared · Workstream: WS01 · Constraints: C-04, C-15, C-24
 * Architecture: docs/architecture/05-registry.md, docs/architecture/09-generated-ui.md
 */
export const PACKAGE_NAME = "@hn/spec-runtime" as const;

export {
  proposalLines,
  proposalOf,
  type ReadProposal,
  readProposal,
  type ShownProposal,
  type ShownRecord,
  STALE,
  visible,
} from "./approval";
export { formatValue, type Region, readText } from "./format";
export {
  type Finding,
  type LintResult,
  lintSurface,
  type Shape,
  type SurfaceCheck,
  type SurfaceProblem,
  type SurfaceRegistry,
} from "./lint";
export {
  type AgendaItem,
  type Drawn,
  type Resolved,
  type ResolveOptions,
  resolveSurface,
} from "./resolve";
export {
  type QueryResult,
  type Reading,
  type RowsReading,
  readRows,
  readValue,
  type Scope,
} from "./values";
