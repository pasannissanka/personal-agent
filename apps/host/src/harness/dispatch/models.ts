/** The most characters in one `model.chunk`: small, so that a long answer does not hold up a tool call (ADR-0042). */
const MAX_PIECE = 16_384;
/** agentd does not want the answer any more, or its run is over. */
export const STOPPED = 499;
const CUT_OFF = 502;

function* cut(text: string): Generator<string> {
  for (let at = 0; at < text.length; ) {
    let end = at + MAX_PIECE;
    // agentd encodes each piece by itself, so the two halves of a character must stay together.
    const last = text.charCodeAt(end - 1);
    if (end < text.length && last >= 0xd800 && last < 0xdc00) end -= 1;
    yield text.slice(at, end);
    at = end;
  }
}

/**
 * Gives the body of a 2xx answer to `send` in pieces, and reads on only when `send` is done. Resolves with the status
 * that ends the call. The body is always read to its end or cancelled.
 */
export async function passOn(
  { ok, status, body }: Response,
  signal: AbortSignal,
  send: (piece: string) => Promise<void>,
): Promise<number> {
  const reader = body?.getReader();
  const stop = () => {
    reader?.cancel().catch(() => {});
  };
  // Ends a read that waits, too.
  signal.addEventListener("abort", stop);
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  try {
    for (let isDone = !ok || !reader; !isDone && !signal.aborted; ) {
      const next = await reader?.read();
      isDone = next?.done !== false;
      for (const piece of cut(decoder.decode(next?.value, { stream: !isDone }))) {
        if (signal.aborted) break;
        await send(piece);
      }
    }
    return signal.aborted ? STOPPED : status;
  } catch {
    return signal.aborted ? STOPPED : CUT_OFF;
  } finally {
    signal.removeEventListener("abort", stop);
    stop();
  }
}
