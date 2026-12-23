/**
 * hostd module `platform`: what the host needs from the operating system. Owning workstream: WS10. Constraints: C-21, C-24.
 * Architecture: docs/architecture/01-trust-zones-and-processes.md (see CONSTRAINTS.md for rules).
 */
import type { Redacted } from "@hn/log";

export interface PlatformPort {
  /** The 32 random bytes that encrypt the store. Rejects when there is no key; never invents a fallback. */
  databaseKey(): Promise<Redacted<Uint8Array>>;
}
