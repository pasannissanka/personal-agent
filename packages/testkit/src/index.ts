/**
 * @hn/testkit: Fakes, fixtures and cassette helpers for tests.
 * Zone: dev · Workstream: WS11 · Constraints: C-24, C-28
 * Architecture: docs/architecture/14-testing-and-evals.md
 */
export const PACKAGE_NAME = "@hn/testkit" as const;

export {
  listFixtureDirs,
  listFixtures,
  readFixture,
  readFixtureJson,
  readRepoFile,
} from "./fixtures";
