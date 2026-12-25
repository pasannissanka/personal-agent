// The logger accepts known fields with strict shapes and drops everything else, so free text has no way in (C-26).
// It checks shape, not origin. A ULID-shaped string, any plain number, and dotted text that is cast or interpolated
// into a LogCode all pass, so callers pass literal codes and never a number that came from a user or a secret.

const LEVELS = ["debug", "info", "warn", "error"] as const;
export type LogLevel = (typeof LEVELS)[number];

/** `area.reason`, as in HnError codes. The type keeps a plain `string` out; the grammar is checked at run time. */
export type LogCode = `${string}.${string}`;

export interface LogFields {
  run_id?: string;
  session_id?: string;
  parent_run_id?: string;
  schedule_id?: string;
  error_code?: LogCode;
  data_class?: "local_only" | "pseudonymizable" | "shareable";
  duration_ms?: number;
  count?: number;
}

export interface Logger {
  debug(event: LogCode, fields?: LogFields): void;
  info(event: LogCode, fields?: LogFields): void;
  warn(event: LogCode, fields?: LogFields): void;
  error(event: LogCode, fields?: LogFields): void;
  /** A logger that adds `fields` to every line. */
  child(fields: LogFields): Logger;
}

export interface LoggerOptions {
  /** Receives one JSON object per call, without a newline. What it throws reaches the caller. */
  sink: (line: string) => void;
  /** Epoch milliseconds. A value that is not a valid date makes the log call throw. */
  now: () => number;
  /** Lowest level written. Default `info`. */
  level?: LogLevel;
}

const ULID = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const CODE = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/;

const isUlid = (v: unknown): boolean => typeof v === "string" && ULID.test(v);
const isCode = (v: unknown): boolean => typeof v === "string" && v.length <= 64 && CODE.test(v);

const SHAPES: Record<keyof LogFields, (v: unknown) => boolean> = {
  run_id: isUlid,
  session_id: isUlid,
  parent_run_id: isUlid,
  schedule_id: isUlid,
  error_code: isCode,
  data_class: (v) => v === "local_only" || v === "pseudonymizable" || v === "shareable",
  duration_ms: (v) => typeof v === "number" && Number.isFinite(v) && v >= 0,
  count: (v) => Number.isSafeInteger(v) && (v as number) >= 0,
};

interface Accepted {
  fields: LogFields;
  dropped: number;
}

/** Keep the fields that fit and count the rest. Never throws: a log call must not break an error path. */
function accept(input: unknown): Accepted {
  if (input === undefined) return { fields: {}, dropped: 0 };
  const fields: Record<string, unknown> = {};
  let dropped = 0;
  try {
    if (typeof input !== "object" || input === null) return { fields, dropped: 1 };
    for (const key of Object.keys(input)) {
      try {
        // Read once, so a getter cannot pass the check and then return something else.
        const value = (input as Record<string, unknown>)[key];
        if (value === undefined) continue;
        if (Object.hasOwn(SHAPES, key) && SHAPES[key as keyof LogFields](value))
          fields[key] = value;
        else dropped++;
      } catch {
        dropped++; // a getter threw
      }
    }
  } catch {
    dropped++; // a proxy refused to list its keys
  }
  return { fields, dropped };
}

export function createLogger(options: LoggerOptions): Logger {
  const { sink, now, level: minimum = "info" } = options;

  const build = (context: Accepted): Logger => {
    const write =
      (level: LogLevel) =>
      (event: LogCode, input?: LogFields): void => {
        if (LEVELS.indexOf(level) < LEVELS.indexOf(minimum)) return;
        const call = accept(input);
        const dropped = context.dropped + call.dropped;
        sink(
          JSON.stringify({
            time: new Date(now()).toISOString(),
            level,
            event: isCode(event) ? event : "log.invalid_event",
            ...context.fields,
            ...call.fields,
            ...(dropped > 0 && { dropped }),
          }),
        );
      };
    return {
      debug: write("debug"),
      info: write("info"),
      warn: write("warn"),
      error: write("error"),
      child(input) {
        const own = accept(input);
        return build({
          fields: { ...context.fields, ...own.fields },
          dropped: context.dropped + own.dropped,
        });
      },
    };
  };
  return build({ fields: {}, dropped: 0 });
}
