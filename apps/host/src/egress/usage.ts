import type { Outcome } from "./audit";
import type { Route } from "./routing";
import { MAX_BODY_BYTES } from "./types";

interface Tokens {
  input: number;
  output: number;
}

const isCount = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;

function tokensIn(json: string): Tokens | undefined {
  try {
    const { prompt_tokens: input, completion_tokens: output } = JSON.parse(json).usage;
    return isCount(input) && isCount(output) ? { input, output } : undefined;
  } catch {
    return undefined;
  }
}

/** Finds the provider's token count in an answer that passes by. */
export class UsageReader {
  readonly #isStream: boolean;
  readonly #decoder = new TextDecoder();
  /** The answer so far, or the start of an event line whose end has not arrived. */
  #rest = "";
  #isTooLarge = false;
  #tokens: Tokens | undefined;

  constructor(isStream: boolean) {
    this.#isStream = isStream;
  }

  add(bytes: Uint8Array): void {
    if (this.#isTooLarge) return;
    const text = this.#decoder.decode(bytes, { stream: true });
    if (this.#isStream) {
      const [first = "", ...lines] = text.split("\n");
      lines.unshift(this.#rest + first);
      this.#rest = lines.pop() ?? "";
      for (const line of lines) this.#line(line);
    } else this.#rest += text;
    if (this.#rest.length <= MAX_BODY_BYTES) return;
    this.#isTooLarge = true;
    this.#rest = "";
  }

  /** The last count so far. None in an answer that is too much to keep. */
  tokens(): Tokens | undefined {
    if (this.#isTooLarge) return undefined;
    if (!this.#isStream) return tokensIn(this.#rest);
    this.#line(this.#rest);
    return this.#tokens;
  }

  #line(line: string): void {
    if (!line.startsWith("data:") || !line.includes('"usage"')) return;
    this.#tokens = tokensIn(line.slice("data:".length)) ?? this.#tokens;
  }
}

/**
 * USD for one request (ADR-0045). Without a final count each byte is a token, unless a count so far is higher. Nothing
 * when it was not sent (no outcome, or `refused`) or when the server answered with an error.
 */
export function costOf(
  { price }: Route,
  outcome: Outcome | undefined,
  counted: Tokens | undefined,
  bytesOut: number,
  bytesIn: number,
): number {
  if (outcome === undefined || outcome === "refused" || outcome === "discarded") return 0;
  const usd = ({ input, output }: Tokens) => (input * price.input + output * price.output) / 1e6;
  if (counted && outcome === "complete") return usd(counted);
  return Math.max(usd({ input: bytesOut, output: bytesIn }), counted ? usd(counted) : 0);
}
