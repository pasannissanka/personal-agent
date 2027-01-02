/** Leaves only the fields of an answer that the user approved (C-04, ADR-0057). */
import { isObject } from "./session";

/** What the approved fields say, as a tree. A leaf is a simple value. */
interface Wanted {
  readonly keys: Map<string, Wanted>;
  isLeaf: boolean;
}
const wanted = (): Wanted => ({ keys: new Map(), isLeaf: false });

function treeOf(fields: readonly string[]): Wanted {
  const root = wanted();
  for (const field of fields) {
    let at = root;
    for (const key of field.split("/").slice(1)) {
      const next = at.keys.get(key) ?? wanted();
      at.keys.set(key, next);
      at = next;
    }
    at.isLeaf = true;
  }
  return root;
}

class OtherForm extends Error {}

function pick(value: unknown, { keys, isLeaf }: Wanted): unknown {
  if (isLeaf) {
    // Whatever is inside a list or an object here, the user has not approved it.
    if (typeof value === "object" && value !== null) throw new OtherForm();
    return value;
  }
  const each = keys.get("*");
  if (each) {
    if (!Array.isArray(value) || keys.size > 1) throw new OtherForm();
    return value.map((item) => pick(item, each));
  }
  if (!isObject(value)) throw new OtherForm();
  const found = [...keys].filter(([key]) => Object.hasOwn(value, key));
  return Object.fromEntries(found.map(([key, next]) => [key, pick(value[key], next)]));
}

/**
 * The approved fields of a tool's result, or undefined when it has another form than they say. Then nothing of it may
 * go on. A field that is missing is left out, but at least one of the outermost ones must be there.
 */
export function approvedFields(
  result: { readonly content: readonly unknown[]; readonly structuredContent?: unknown },
  fields: readonly string[],
): Record<string, unknown> | undefined {
  try {
    const left = pick(result.structuredContent ?? textOf(result.content), treeOf(fields));
    return isObject(left) && Object.keys(left).length > 0 ? left : undefined;
  } catch {
    return undefined;
  }
}

/** Servers without structured results send them as JSON in one text. */
function textOf(content: readonly unknown[]): unknown {
  const [only] = content;
  if (content.length !== 1 || !isObject(only) || only.type !== "text") throw new OtherForm();
  return JSON.parse(String(only.text));
}
