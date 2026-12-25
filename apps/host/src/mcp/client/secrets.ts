import type { Redacted } from "@hn/log";

/** A shorter needle would also be found where there is no secret. */
const MIN_ENCODED = 6;

/** Every text and number in a JSON value, in order and joined, so that a value cut into parts is seen too. */
function textOf(value: unknown, isWithKeys: boolean): string {
  const found: string[] = [];
  const open: unknown[] = [value];
  // Not recursive: the server chooses how deep it goes.
  while (open.length > 0) {
    const next = open.pop();
    if (typeof next === "string" || typeof next === "number") found.push(String(next));
    else if (Array.isArray(next)) for (const item of next.toReversed()) open.push(item);
    else if (typeof next === "object" && next !== null)
      for (const [key, item] of Object.entries(next).reverse()) {
        if (isWithKeys) open.push(item, key);
        // A content part says its type between two pieces of text.
        else if (key !== "type") open.push(item);
      }
  }
  return found.join("");
}

const char = (hex: string, radix: number, given: string): string => {
  const code = Number.parseInt(hex, radix);
  return code <= 0x10ffff ? String.fromCodePoint(code) : given;
};

/** Undoes the escapes of URLs, JSON and HTML, wherever they stand. */
const unescaped = (text: string): string =>
  text
    .replace(/(?:%|\\x)([0-9a-f]{2})|\\u([0-9a-f]{4})/gi, (all, byte, unit) =>
      char(byte ?? unit, 16, all),
    )
    .replace(/&#(?:x([0-9a-f]{1,6})|([0-9]{1,7}));/gi, (all, hex, decimal) =>
      hex ? char(hex, 16, all) : char(decimal, 10, all),
    )
    .replace(/\\(["\\/])/g, "$1");

const noSpace = (text: string) => text.replace(/\s+/g, "");
const base64Text = (text: string) =>
  noSpace(text).replace(/[-_]/g, (sign) => (sign === "-" ? "+" : "/"));
const hexText = (text: string) => text.toLowerCase().replace(/[^0-9a-z]+/g, "");

/** The part of its base64 that is the same whatever stands before and after it, for each way to line up. */
function base64Needles(bytes: Buffer): string[] {
  return [0, 1, 2].map((before) => {
    const all = Buffer.concat([Buffer.alloc(before), bytes]);
    const start = Math.ceil((before * 8) / 6);
    return all.toString("base64").slice(start, Math.floor((all.length * 8) / 6));
  });
}

/**
 * Whether a server's answer holds one of its secrets: as it is, escaped, or in base64 or hex (C-01, C-21). It finds a
 * server that repeats its token by mistake. One that wants to hide the token can always write it in a way of its own.
 */
export function holdsSecret(answer: unknown, secrets: readonly Redacted<string>[]): boolean {
  const texts = [textOf(answer, true), textOf(answer, false)];
  const views = [...new Set([...texts, ...texts.map(unescaped)])];
  const plain = [...new Set([...views, ...views.map(noSpace)])];
  const base64 = views.map(base64Text);
  const hex = views.map(hexText);
  const has = (texts: string[], needles: string[]) =>
    needles.some((needle) => texts.some((view) => view.includes(needle)));
  return secrets.some((secret) => {
    const value = secret.reveal();
    if (value === "") return false;
    const bytes = Buffer.from(value);
    const long = (needles: string[]) => needles.filter((needle) => needle.length >= MIN_ENCODED);
    return (
      has(plain, [value, encodeURIComponent(bytes.toString())]) ||
      has(base64, long(base64Needles(bytes))) ||
      has(hex, long([bytes.toString("hex")]))
    );
  });
}
