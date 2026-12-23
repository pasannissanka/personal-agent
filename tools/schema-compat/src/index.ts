/**
 * @hn/tool-schema-compat: Checks schema compatibility and the version-bump rule between spec revisions.
 * Zone: dev · Workstream: WS01 · Constraints: C-24
 * Architecture: docs/architecture/11-contracts.md
 *
 * A change is breaking when a document valid under the old schema may be refused by the new one, or when a field's
 * data class is loosened (C-04). A keyword this file does not know is breaking: "Unsure? Treat it as major."
 */
export const PACKAGE_NAME = "@hn/tool-schema-compat" as const;

export interface Change {
  path: string;
  change: string;
  breaking: boolean;
}

export interface CliResult {
  code: number;
  out: string[];
}

type Node = Record<string, unknown>;

const isNode = (v: unknown): v is Node => typeof v === "object" && v !== null && !Array.isArray(v);

/** JSON with sorted keys, so that key order never counts as a change. */
const stable = (v: unknown): string =>
  JSON.stringify(v, (_, x: unknown) =>
    isNode(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x,
  ) ?? "undefined";
const same = (a: unknown, b: unknown) => stable(a) === stable(b);

const ANNOTATIONS = new Set(["$id", "$schema", "title", "description"]);
/** Compared together with another keyword. */
const PAIRED = new Set(["required", "enum"]);
const LOWER_BOUNDS = new Set([
  "minLength",
  "minimum",
  "exclusiveMinimum",
  "minItems",
  "minProperties",
]);
const UPPER_BOUNDS = new Set([
  "maxLength",
  "maximum",
  "exclusiveMaximum",
  "maxItems",
  "maxProperties",
]);
const DATA_CLASSES = ["shareable", "pseudonymizable", "local_only"];

const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const props = (n: Node): Node => (isNode(n.properties) ? n.properties : {});

/** The values `const` or `enum` allows; undefined when neither is present. */
function allowedValues(n: Node): string[] | undefined {
  if ("const" in n) return [stable(n.const)];
  return Array.isArray(n.enum) ? n.enum.map(stable) : undefined;
}

/** The properties whose `const` differs in every variant, such as `method`. */
function tagsOf(variants: readonly unknown[]): string[] {
  const [first] = variants;
  if (!isNode(first)) return [];
  return Object.keys(props(first)).filter((key) => {
    const values = variants.map((v) => {
      const p = isNode(v) ? props(v)[key] : undefined;
      return isNode(p) && "const" in p ? stable(p.const) : undefined;
    });
    return !values.includes(undefined) && new Set(values).size === values.length;
  });
}

/** Every difference between two schemas, in the order of the old schema's keywords. */
export function classify(oldSchema: unknown, newSchema: unknown): Change[] {
  if (!isNode(oldSchema) || !isNode(newSchema))
    throw new Error("schema-compat: a schema must be a JSON object");
  const out: Change[] = [];
  compare(oldSchema, newSchema, "$", out);
  return out;
}

function compare(before: unknown, after: unknown, path: string, out: Change[]): void {
  if (same(before, after)) return;
  const add = (change: string, breaking: boolean, at = path) =>
    out.push({ path: at, change, breaking });
  if (!isNode(before) || !isNode(after)) {
    add("schema replaced", true);
    return;
  }

  const oldValues = allowedValues(before);
  const newValues = allowedValues(after);
  if (!same(oldValues, newValues)) {
    if (!newValues) add("value list dropped", false);
    else if (!oldValues) add("value list added", true);
    else {
      const lost = oldValues.filter((v) => !newValues.includes(v));
      const gained = newValues.filter((v) => !oldValues.includes(v));
      if (lost.length > 0) add(`value removed: ${lost.join(", ")}`, true);
      if (gained.length > 0) add(`value added: ${gained.join(", ")}`, false);
    }
  }

  compareProperties(before, after, path, out);

  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const a = before[key];
    const b = after[key];
    if (ANNOTATIONS.has(key) || PAIRED.has(key) || key === "const" || key === "properties")
      continue;
    if (same(a, b)) continue;
    const verb = a === undefined ? "added" : b === undefined ? "dropped" : "changed";
    if (LOWER_BOUNDS.has(key) || UPPER_BOUNDS.has(key)) {
      const looser =
        b === undefined ||
        (typeof a === "number" && typeof b === "number" && (LOWER_BOUNDS.has(key) ? b < a : b > a));
      add(`${key} ${a ?? "none"} -> ${b ?? "none"}`, !looser);
    } else if (key === "pattern" || key === "format") {
      add(`${key} ${verb}`, b !== undefined);
    } else if (key === "x-hn-refine") {
      for (const id of list(b)) if (!list(a).includes(id)) add(`rule added: ${id}`, true);
      for (const id of list(a)) if (!list(b).includes(id)) add(`rule removed: ${id}`, false);
    } else if (key === "x-hn-data-class") {
      const stricter = DATA_CLASSES.indexOf(String(b)) > DATA_CLASSES.indexOf(String(a));
      add(`data class ${a ?? "none"} -> ${b ?? "none"}`, !(a !== undefined && stricter));
    } else if (key === "items" || key === "propertyNames") {
      const at = key === "items" ? `${path}[]` : `${path}.<key>`;
      if (a === undefined || b === undefined) add(`${key} ${verb}`, b !== undefined, at);
      else compare(a, b, at, out);
    } else if (key === "additionalProperties") {
      if (a === false) add("other keys allowed", false, `${path}.*`);
      else if (isNode(a) && isNode(b)) compare(a, b, `${path}.*`, out);
      else add(`${key} ${verb}`, true, `${path}.*`);
    } else if ((key === "oneOf" || key === "anyOf") && Array.isArray(a) && Array.isArray(b)) {
      compareVariants(a, b, path, out);
    } else {
      add(`${key} ${verb}`, true);
    }
  }
}

function compareProperties(before: Node, after: Node, path: string, out: Change[]): void {
  const a = props(before);
  const b = props(after);
  const wasRequired = list(before.required);
  const isRequired = list(after.required);
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const at = `${path}.${key}`;
    const required = isRequired.includes(key);
    if (!Object.hasOwn(b, key)) {
      out.push({ path: at, change: "field removed", breaking: true });
    } else if (!Object.hasOwn(a, key)) {
      // An object that was open may already hold this key with any value.
      const breaking = required || before.additionalProperties !== false;
      const change = required ? "required field added" : "optional field added";
      out.push({ path: at, change, breaking });
    } else {
      if (required && !wasRequired.includes(key))
        out.push({ path: at, change: "became required", breaking: true });
      if (!required && wasRequired.includes(key))
        out.push({ path: at, change: "became optional", breaking: false });
      compare(a[key], b[key], at, out);
    }
  }
  // A key can be required without being described.
  for (const key of isRequired)
    if (!wasRequired.includes(key) && !Object.hasOwn(b, String(key)))
      out.push({ path: `${path}.${key}`, change: "became required", breaking: true });
}

function compareVariants(
  before: readonly unknown[],
  after: readonly unknown[],
  path: string,
  out: Change[],
): void {
  // One variant alone is told apart by any const, so the tag has to work on both sides.
  const tag = tagsOf(before).find((key) => tagsOf(after).includes(key));
  const tagValue = (v: unknown) => {
    const p = tag !== undefined && isNode(v) ? props(v)[tag] : undefined;
    return isNode(p) && "const" in p ? String(p.const) : undefined;
  };
  const left = [...after];
  for (const [i, variant] of before.entries()) {
    const value = tagValue(variant);
    const at = value === undefined ? `${path}[${i}]` : `${path}[${tag}=${value}]`;
    const match = left.findIndex((v) =>
      value === undefined
        ? isNode(variant) && isNode(v) && classify(variant, v).every((c) => !c.breaking)
        : tagValue(v) === value,
    );
    if (match === -1) {
      out.push({ path: at, change: "variant removed", breaking: true });
      continue;
    }
    compare(variant, left[match], at, out);
    left.splice(match, 1);
  }
  for (const variant of left) {
    const value = tagValue(variant);
    // An untagged variant may overlap another one, and `oneOf` then refuses what both accept.
    out.push({
      path: value === undefined ? path : `${path}[${tag}=${value}]`,
      change: "variant added",
      breaking: value === undefined,
    });
  }
}

const describe = ({ path, change, breaking }: Change) =>
  `${breaking ? "BREAKING" : "additive"} ${path}: ${change}`;

/** The specs directory at one point in history. */
export interface Revision {
  /** Spec id to JSON Schema. */
  specs: ReadonlyMap<string, unknown>;
  /** Spec id to the N of each `specs/fixtures/<id>/v<N>`. */
  versions: ReadonlyMap<string, readonly number[]>;
  /** Text of `specs/CHANGELOG.md`. */
  changelog: string;
  /** Paths relative to `specs/migrations`. */
  migrations: readonly string[];
}

/** What a breaking change to `id` still lacks. `entries` are the new changelog lines that name it. */
function bumpProblems(
  id: string,
  base: Revision,
  head: Revision,
  entries: readonly string[],
): string[] {
  const out: string[] = [];
  const was = base.versions.get(id) ?? [];
  const now = head.versions.get(id) ?? [];
  const previous = Math.max(0, ...was);
  const latest = Math.max(0, ...now);
  if (latest <= previous)
    out.push(`${id}: breaking change; add fixtures in specs/fixtures/${id}/v${previous + 1}`);
  for (const n of was)
    if (!now.includes(n)) out.push(`${id}: keep the old fixtures in specs/fixtures/${id}/v${n}`);
  const target = Math.max(latest, previous + 1);
  const migrated = head.migrations.some((file) => file.startsWith(`${id}/v${target}.`));
  if (!migrated && !entries.some((line) => /no upcaster/i.test(line)))
    out.push(
      `${id}: breaking change; add specs/migrations/${id}/v${target}.*, or say "No upcaster" and why in its changelog line`,
    );
  return out;
}

/** The version-bump rule of docs/architecture/11-contracts.md, for every spec that differs between two revisions. */
export function checkRevision(base: Revision, head: Revision): CliResult {
  const oldLines = new Set(base.changelog.split(/\r?\n/));
  const newLines = head.changelog.split(/\r?\n/).filter((line) => !oldLines.has(line));
  const problems: string[] = [];
  let changed = 0;
  for (const id of [...new Set([...base.specs.keys(), ...head.specs.keys()])].sort()) {
    const before = base.specs.get(id);
    const after = head.specs.get(id);
    const changes = before && after ? classify(before, after) : [];
    if (before && after && changes.length === 0) continue;
    changed++;
    const entries = newLines.filter((line) => line.includes(`\`${id}\``));
    const found: string[] = [];
    if (entries.length === 0)
      found.push(`${id}: changed; add a specs/CHANGELOG.md line that names \`${id}\``);

    if (changes.some((c) => c.breaking)) found.push(...bumpProblems(id, base, head, entries));
    if (found.length > 0) problems.push(...found, ...changes.map((c) => `  ${id} ${describe(c)}`));
  }
  return problems.length > 0
    ? { code: 1, out: [...problems, "schema-compat: failed (docs/guides/change-a-spec.md)"] }
    : { code: 0, out: [`schema-compat: ok (${head.specs.size} specs, ${changed} changed)`] };
}

/** `schema-compat <old.schema.json> <new.schema.json>`: reports only, so exits 0 unless the usage is wrong. */
export function runCli(argv: readonly string[], readJson: (path: string) => unknown): CliResult {
  const [oldPath, newPath] = argv;
  if (argv.length !== 2 || oldPath === undefined || newPath === undefined) {
    return {
      code: 2,
      out: ["usage: schema-compat <old.schema.json> <new.schema.json> | check [--base <ref>]"],
    };
  }
  const changes = classify(readJson(oldPath), readJson(newPath));
  const breaking = changes.filter((c) => c.breaking).length;
  return {
    code: 0,
    out: [
      ...changes.map(describe),
      `schema-compat: ${breaking} breaking, ${changes.length - breaking} additive`,
    ],
  };
}
