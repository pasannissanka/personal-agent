import { HostSocketError } from "./errors";

/** Cuts a byte stream into JSON values, one per line. Bytes are counted before anything is decoded. */
export class FrameReader {
  readonly #max: number;
  /** The open frame, copied: a view would keep the whole buffer that it came in. */
  #open = new Uint8Array(0);
  #size = 0;

  constructor(max: number) {
    this.#max = max;
  }

  *read(chunk: Uint8Array): Generator<unknown> {
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf(10, start);
      this.#append(chunk.subarray(start, newline === -1 ? chunk.length : newline));
      if (newline === -1) return;
      const frame = this.#open.subarray(0, this.#size);
      this.#open = new Uint8Array(0);
      this.#size = 0;
      start = newline + 1;
      yield parseJson(frame);
    }
  }

  #append(part: Uint8Array): void {
    const size = this.#size + part.length;
    if (size > this.#max) throw new HostSocketError("host.frame_too_long");
    if (size > this.#open.length) {
      const grown = new Uint8Array(Math.min(this.#max, Math.max(size, this.#open.length * 2)));
      grown.set(this.#open.subarray(0, this.#size));
      this.#open = grown;
    }
    this.#open.set(part, this.#size);
    this.#size = size;
  }
}

function parseJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    // The parser's own message quotes the frame (C-26).
    throw new HostSocketError("host.bad_frame");
  }
}
