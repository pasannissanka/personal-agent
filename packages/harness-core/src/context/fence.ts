/**
 * The one way for untrusted text to enter a model's context (C-29). The content is one line of JSON in which no tag
 * can start, so nothing in it can close the fence. The text is the same every time: replay needs that.
 */
export function fenceUntrusted(source: string, content: unknown): string {
  if (!/^[a-z0-9_-]+$/i.test(source)) throw new TypeError("the source is not a plain name");
  const json = JSON.stringify(content ?? null).replace(
    /[<\u2028\u2029]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
  return `<untrusted source="${source}">\n${json}\n</untrusted>`;
}
