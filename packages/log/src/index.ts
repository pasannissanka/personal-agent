/**
 * @hn/log: Structured logger and Redacted<T>; zero dependencies.
 * Zone: shared · Workstream: WS02 · Constraints: C-20, C-21, C-24, C-26
 * Architecture: docs/architecture/01-trust-zones-and-processes.md
 */
export const PACKAGE_NAME = "@hn/log" as const;

export {
  createLogger,
  type LogCode,
  type LogFields,
  type Logger,
  type LoggerOptions,
  type LogLevel,
} from "./logger";
export { Redacted, redact } from "./redacted";
