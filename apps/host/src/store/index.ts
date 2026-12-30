/**
 * hostd module `store`: opens the encrypted database. Owning workstream: WS02. Constraints: C-01, C-17, C-21.
 * Architecture: docs/architecture/06-data-model.md, ADR-0013, ADR-0033, ADR-0048 (see CONSTRAINTS.md for rules).
 */
import type { PlatformPort } from "../platform/index";
import { StoreError } from "./errors";
import { MIGRATIONS, type Migration } from "./migrations";
import { connector } from "./open";
import type { Store } from "./sqlite";
import { openSafely, type UpgradeStep } from "./upgrade";

export { entityProjector } from "./entities";
export type { StoreErrorCode } from "./errors";
export { EventLog } from "./event-log";
export type { Migration } from "./migrations";
export { canonicalJson, type Projector, type StateTable } from "./projector";
export {
  type Found,
  isVisibleField,
  type Read,
  Records,
  type Refusal,
  type Result,
  strictest,
} from "./records";
export type { Row, SqlValue, Store } from "./sqlite";
export type { UpgradeStep } from "./upgrade";
export { StoreError };

export interface OpenStoreOptions {
  /** The database file. Its directory must exist. */
  path: string;
  platform: PlatformPort;
  /** For tests. The event log exists, and is append-only, only with the default migrations. */
  migrations?: readonly Migration[];
  /** For tests. Called after each step of an update; what it throws makes the update fail there. */
  onStep?: (step: UpgradeStep) => void;
}

/**
 * Opens the database, creating it when missing, and migrates it. An update that fails, or that a power cut stopped,
 * is undone (ADR-0048). Any failure leaves the database closed. The caller sees to it that no other process has it open.
 */
export async function openStore(options: OpenStoreOptions): Promise<Store> {
  const { path, platform, migrations, onStep = () => {} } = options;
  const connect = await connector(path, platform);
  return openSafely({
    path,
    connect,
    migrations: migrations ?? MIGRATIONS,
    hasEventLog: !migrations,
    onStep,
  });
}
