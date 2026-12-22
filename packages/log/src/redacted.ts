const PLACEHOLDER = "[redacted]";
/** Node and Bun call this for `console.log` and `util.inspect`. */
const INSPECT: unique symbol = Symbol.for("nodejs.util.inspect.custom") as never;

/** A secret in transit (C-21). Every conversion gives a placeholder; only `reveal()` returns the value. */
export class Redacted<T> {
  readonly #value: T;

  constructor(value: T) {
    this.#value = value;
  }

  /** Call this only where the secret is used, never to build a message. */
  reveal(): T {
    return this.#value;
  }

  toString(): string {
    return PLACEHOLDER;
  }

  toJSON(): string {
    return PLACEHOLDER;
  }

  [INSPECT](): string {
    return PLACEHOLDER;
  }
}

export function redact<T>(value: T): Redacted<T> {
  return new Redacted(value);
}
