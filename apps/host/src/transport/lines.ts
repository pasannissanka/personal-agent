/** Reads messages of one line each, for both ends. */
import type { Duplex } from "node:stream";

const NEWLINE = 0x0a;

/**
 * Calls `onLine` for each line until it returns false, and `onTooLong` once, instead of keeping a line of more than
 * `maxBytes`. After either, the rest of the input is ignored.
 */
export function readLines(
  socket: Duplex,
  maxBytes: number,
  onLine: (line: Buffer) => boolean,
  onTooLong: () => void,
): void {
  let buffer = Buffer.alloc(0);
  let size = 0;
  let isOver = false;
  socket.on("data", (chunk: Buffer) => {
    let rest = chunk;
    while (!isOver) {
      const end = rest.indexOf(NEWLINE);
      const part = end < 0 ? rest : rest.subarray(0, end);
      if (size + part.length > maxBytes) {
        isOver = true;
        buffer = Buffer.alloc(0);
        onTooLong();
        return;
      }
      if (size + part.length > buffer.length) {
        // Twice as large, so that many small chunks stay cheap.
        const larger = Buffer.alloc(Math.max(size + part.length, 2 * buffer.length));
        buffer.copy(larger, 0, 0, size);
        buffer = larger;
      }
      part.copy(buffer, size);
      size += part.length;
      if (end < 0) return;
      const line = buffer.subarray(0, size);
      buffer = Buffer.alloc(0);
      size = 0;
      isOver = !onLine(line);
      rest = rest.subarray(end + 1);
    }
  });
}

/** Undefined when it is not JSON in UTF-8. */
export function parseLine(line: Buffer): unknown {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(line));
  } catch {
    return undefined;
  }
}
