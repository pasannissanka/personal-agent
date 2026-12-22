/**
 * @hn/tool-schema-compat: Checks schema compatibility and the version-bump rule between spec revisions.
 * Zone: dev · Workstream: WS01 · Constraints: C-24
 * Architecture: docs/architecture/11-contracts.md
 *
 * P0 stub (WS01-P0-05): reports the fields added and removed between two schema versions. The breaking-change
 * classification and the version-bump rule land with IPC v1 (WS01-P1-01).
 */
export const PACKAGE_NAME = "@hn/tool-schema-compat" as const;

export interface SchemaDiff {
  added: string[];
  removed: string[];
}

type Node = Record<string, unknown>;

const isNode = (v: unknown): v is Node => typeof v === "object" && v !== null && !Array.isArray(v);

const COMBINATORS = ["oneOf", "anyOf", "allOf"] as const;

/** Adds every field path under `node` to `out`. `prefix` is the path of `node` itself ("" at the root). */
function collect(node: unknown, prefix: string, out: Set<string>): void {
  if (!isNode(node)) return;
  const props = node.properties;
  if (isNode(props)) {
    for (const [key, child] of Object.entries(props)) {
      const path = prefix === "" ? key : `${prefix}.${key}`;
      out.add(path);
      collect(child, path, out);
    }
  }
  if (node.items !== undefined) collect(node.items, `${prefix}[]`, out);
  for (const c of COMBINATORS) {
    const variants = node[c];
    if (Array.isArray(variants)) for (const v of variants) collect(v, prefix, out);
  }
}

/** Every field path of a schema: dotted property paths, `[]` for array items, combinator variants merged. */
export function fieldPaths(schema: unknown): Set<string> {
  if (!isNode(schema)) throw new Error("schema-compat: a schema must be a JSON object");
  const out = new Set<string>();
  collect(schema, "", out);
  return out;
}

/** Fields present only in `newSchema` (added) and only in `oldSchema` (removed), each sorted. */
export function diffSchemas(oldSchema: unknown, newSchema: unknown): SchemaDiff {
  const before = fieldPaths(oldSchema);
  const after = fieldPaths(newSchema);
  return {
    added: [...after].filter((p) => !before.has(p)).sort(),
    removed: [...before].filter((p) => !after.has(p)).sort(),
  };
}

export interface CliResult {
  code: number;
  out: string[];
}

/** `schema-compat <old.schema.json> <new.schema.json>`: reports only, so exits 0 unless the usage is wrong. */
export function runCli(argv: readonly string[], readJson: (path: string) => unknown): CliResult {
  if (argv.length !== 2) {
    return { code: 2, out: ["usage: schema-compat <old.schema.json> <new.schema.json>"] };
  }
  const [oldPath, newPath] = argv as [string, string];
  const { added, removed } = diffSchemas(readJson(oldPath), readJson(newPath));
  return {
    code: 0,
    out: [
      ...added.map((p) => `+ ${p}`),
      ...removed.map((p) => `- ${p}`),
      `schema-compat: ${added.length} added, ${removed.length} removed`,
    ],
  };
}
