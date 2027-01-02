/**
 * @hn/testkit: Fakes, fixtures and cassette helpers for tests.
 * Zone: dev · Workstream: WS11 · Constraints: C-24, C-28
 * Architecture: docs/architecture/14-testing-and-evals.md
 */
export const PACKAGE_NAME = "@hn/testkit" as const;

export {
  compileProbe,
  compileProgram,
  PROBE_PROGRAM,
  type ProbeLine,
  type ProbeRow,
  type ProbeTarget,
  probeBoundary,
  probeOver,
  type RunProbe,
} from "./boundary-probe";
export { FakeClock } from "./clock";
export {
  CORE_ENTITY_TYPES,
  type CoreEntityType,
  type DatasetOptions,
  type MakeOptions,
  makeDataset,
  makeEntity,
} from "./factories";

export {
  listFixtureDirs,
  listFixtures,
  readFixture,
  readFixtureJson,
  readRepoFile,
} from "./fixtures";
export { hostileToolLists } from "./hostile-mcp";
export {
  CassetteMismatch,
  CassettePlayer,
  FakeAgent,
  FakeHost,
  type Frame,
  ipcCassettes,
  type Side,
} from "./ipc";
export { type ChatRequest, localRouting, type ModelScript, serveModel } from "./model-stand-in";
export { PERSONAS, type Persona, persona } from "./personas";
export { launchUnjailed, runProgram } from "./programs";
export { createRng, type Rng, ulid } from "./random";
