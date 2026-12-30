/**
 * @hn/validate: Shared validators over spec-schema.
 * Zone: shared · Workstream: WS01 · Constraints: C-04, C-14, C-18, C-24
 * Architecture: docs/architecture/11-contracts.md
 */
import {
  type AgentDefinition,
  CoreToolName,
  DATA_CLASS_KEY,
  DataClass,
  OUTPUT_SPECS,
  QUERY_FIELDS,
  type Query,
  type RegistryAuthor,
  type Surface,
  type SurfaceComponent,
  Surface as SurfaceSpec,
  specs,
  TOOL_NAME_CHARSET,
  TOOL_NAME_GRAMMAR,
} from "@hn/spec-schema";

export const PACKAGE_NAME = "@hn/validate" as const;

/** The C-14 grammar constants; one definition, in @hn/spec-schema. */
export { TOOL_NAME_CHARSET, TOOL_NAME_GRAMMAR };

export type ParsedToolName =
  | { tier: "core"; name: string }
  | { tier: "mcp"; server: string; tool: string }
  | { tier: "pack"; pack: string; name: string };

/** Split a tool name into its tier and parts (C-14), or null when it breaks the grammar. */
export function parseToolName(name: string): ParsedToolName | null {
  if (name.length > 64 || !TOOL_NAME_GRAMMAR.test(name)) return null;
  const parts = name.split("__");
  if (parts.length === 1) return { tier: "core", name };
  const [prefix, a, b] = parts as [string, string, string];
  return prefix === "mcp"
    ? { tier: "mcp", server: a, tool: b }
    : { tier: "pack", pack: a, name: b };
}

/** Every registered spec id, sorted (the keys of `specs`; specs/dist holds one schema per id). */
export const SPEC_IDS: readonly string[] = Object.freeze(Object.keys(specs).sort());

type ZodFailure = NonNullable<ReturnType<(typeof specs)[string]["safeParse"]>["error"]>;

export type IssueCode =
  | ZodFailure["issues"][number]["code"]
  | "unknown_spec"
  | "unknown_tool"
  | "forbidden_tool"
  | "unknown_output_schema"
  | "missing_data_class"
  | "unknown_data_class"
  | "unsupported_ref"
  | "unsupported_keyword"
  | "too_deep"
  | "too_large"
  | "missing_root"
  | "unknown_component"
  | "duplicate_component"
  | "used_twice"
  | "cycle"
  | "unused_component"
  | "undeclared_query";

/** What is wrong and where. `path` can hold keys from the input, so never log it (C-26). */
export interface Issue {
  code: IssueCode;
  path: (string | number)[];
}

export type ValidateResult = { ok: true; value: unknown } | { ok: false; issues: Issue[] };

/**
 * Validate parsed JSON against spec `id` with its Zod source, refinements included (C-18). The one validator for
 * spec-shaped input such as model output and IPC frames; never `JSON.parse` plus a cast.
 */
export function validate(id: string, value: unknown): ValidateResult {
  const schema = Object.hasOwn(specs, id) ? specs[id] : undefined;
  if (schema === undefined) return { ok: false, issues: [{ code: "unknown_spec", path: [] }] };
  const r = schema.safeParse(value);
  if (r.success) return { ok: true, value: r.data };
  return {
    ok: false,
    issues: r.error.issues.map((i) => ({
      code: i.code,
      path: i.path.map((p) => (typeof p === "number" ? p : String(p))),
    })),
  };
}

/**
 * Check that a tool name is well formed and that the tool exists (C-14). `known` lists the installed `mcp__` and
 * `pack__` tools; it cannot add a core tool.
 */
export function validateToolName(name: unknown, known: ReadonlySet<string>): Issue[] {
  const r = validate("tool-name", name);
  if (!r.ok) return r.issues;
  const tool = r.value as string;
  const exists = tool.includes("__") ? known.has(tool) : CoreToolName.safeParse(tool).success;
  return exists ? [] : [{ code: "unknown_tool", path: [] }];
}

/**
 * Check the last answer of an agent against the spec that its `outputSchema` names (ADR-0049). A name without a spec
 * accepts nothing. Limit the bytes of the answer first: this parses all of it.
 */
export function validateOutput(outputSchema: string, value: unknown): ValidateResult {
  const id = Object.hasOwn(OUTPUT_SPECS, outputSchema)
    ? OUTPUT_SPECS[outputSchema as keyof typeof OUTPUT_SPECS]
    : undefined;
  if (id === undefined) return { ok: false, issues: [{ code: "unknown_output_schema", path: [] }] };
  const r = validate(id, value);
  return r.ok ? r : { ok: false, issues: r.issues.slice(0, MAX_ISSUES) };
}

/** An agent that starts another one is the vendor's own (C-11). */
const SPAWN_TOOL = "run_subagent";

/**
 * Check the body of an `agent` object: its spec, whether its tools and its `outputSchema` exist, and that only an agent
 * of the vendor lists `run_subagent` (C-11). `author` must be who really sent the object, not what the object claims.
 * `known` is as for `validateToolName`.
 */
export function validateAgent(
  body: unknown,
  { author, known }: { author: RegistryAuthor; known: ReadonlySet<string> },
): Issue[] {
  const r = validate("agent-definition", body);
  if (!r.ok) return r.issues;
  const { tools, disallowedTools, outputSchema } = r.value as AgentDefinition;
  const issues = tools.flatMap((tool, n): Issue[] => {
    const path = ["tools", n];
    if (tool === SPAWN_TOOL && author !== "vendor") return [{ code: "forbidden_tool", path }];
    const exists = tool.endsWith("*")
      ? [...known].some((name) => name.startsWith(tool.slice(0, -1)))
      : validateToolName(tool, known).length === 0;
    return exists ? [] : [{ code: "unknown_tool", path }];
  });
  // A wrong core name would forbid nothing. A tool that is not installed can be forbidden.
  for (const [n, tool] of disallowedTools.entries()) {
    if (!tool.includes("__") && !CoreToolName.safeParse(tool).success) {
      issues.push({ code: "unknown_tool", path: ["disallowedTools", n] });
    }
  }
  if (outputSchema !== undefined && !Object.hasOwn(OUTPUT_SPECS, outputSchema)) {
    issues.push({ code: "unknown_output_schema", path: ["outputSchema"] });
  }
  return issues;
}

/** What a query gives: one value, named fields, or rows. `lintSurface` of @hn/spec-runtime takes the same shape. */
export type ResultShape =
  "value" | { fields: Readonly<Record<string, ResultShape>> } | { rows: ResultShape };

/** What a valid `query` body gives, read from the spec alone: no record and no store is needed. */
export function resultShape({ type, rows, totals = {} }: Query): ResultShape {
  const shapeOf = (field: string): ResultShape => {
    const kind = QUERY_FIELDS.get(type)?.get(field);
    if (kind === "ref") return { fields: { type: "value", id: "value" } };
    return kind === "list" ? { rows: "value" } : "value";
  };
  const row = rows && Object.fromEntries(rows.fields.map((name) => [name, shapeOf(name)]));
  return {
    fields: {
      ...(row && { rows: { rows: { fields: row } } }),
      ...Object.fromEntries(Object.keys(totals).map((name) => [name, "value" as const])),
    },
  };
}

/** What is wrong with a surface. `component` is the id of the component to repair. */
export interface SurfaceIssue extends Issue {
  component?: string;
}
export type SurfaceResult = { ok: true; value: Surface } | { ok: false; issues: SurfaceIssue[] };

/** How deep the components of a surface may nest, the root included. */
const MAX_SURFACE_DEPTH = 16;
/** How many components a surface may draw, when every list is full. */
const MAX_DRAWN = 2000;
/** The most rows that a List or an Agenda draws, also without `max_rows`. */
const MAX_ROWS = 50;
const MAX_QUERIES = 32;
/** Of one query or one command. */
const MAX_ARGS = 16;

/**
 * Check the body of a `surface` object: its spec, then that its components form one tree from the root, that the tree
 * is not too deep or too large, and that each pointer names a query of the surface. Whether the query, its fields and
 * the commands exist is not checked here: that needs the registry. Use the returned value, not the input. Limit the
 * bytes of the body first: this parses all of it.
 */
export function validateSurface(body: unknown): SurfaceResult {
  const r = validate("surface", body);
  if (!r.ok) {
    return { ok: false, issues: r.issues.slice(0, MAX_ISSUES).map((i) => named(body, i)) };
  }
  const surface = r.value as Surface;
  const issues = treeIssues(surface);
  return issues.length > 0
    ? { ok: false, issues: issues.slice(0, MAX_ISSUES) }
    : { ok: true, value: surface };
}

/** Add the id of the component that a path leads into, when the id is a valid one. */
function named(body: unknown, issue: Issue): SurfaceIssue {
  const [list, n] = issue.path;
  if (list !== "components" || typeof n !== "number" || !isObject(body)) return issue;
  const component: unknown = Array.isArray(body.components) ? body.components[n] : undefined;
  const id = isObject(component) ? SurfaceSpec.shape.root.safeParse(component.id).data : undefined;
  return id === undefined ? issue : { ...issue, component: id };
}

type Path = (string | number)[];

/** The components that this one holds. */
function childrenOf(c: SurfaceComponent): { id: string; path: Path }[] {
  if ("children" in c) return c.children.map((id, n) => ({ id, path: ["children", n] }));
  return c.component === "List" ? [{ id: c.item, path: ["item"] }] : [];
}

/** The pointers of a component. */
function pointersOf(c: SurfaceComponent): { pointer: string; path: Path }[] {
  // An argument can have the name `path`, so `args` itself is not taken for a pointer.
  const { args = {}, ...rest } = c.component === "Button" ? c : { ...c, args: undefined };
  const props: [Path, unknown][] = [
    ...Object.entries(rest).map(([key, value]): [Path, unknown] => [[key], value]),
    ...Object.entries(args).map(([key, value]): [Path, unknown] => [["args", key], value]),
  ];
  return props.flatMap(([path, value]) =>
    isObject(value) && typeof value.path === "string"
      ? [{ pointer: value.path, path: [...path, "path"] }]
      : [],
  );
}

function treeIssues({ root, components, queries }: Surface): SurfaceIssue[] {
  const issues: SurfaceIssue[] = [];
  const at = new Map<string, number>();
  for (const [n, { id }] of components.entries()) {
    if (at.has(id)) {
      issues.push({
        code: "duplicate_component",
        path: ["components", n, "id"],
        component: id,
      });
    } else at.set(id, n);
  }
  if (!at.has(root)) issues.push({ code: "missing_root", path: ["root"], component: root });
  if (Object.keys(queries).length > MAX_QUERIES)
    issues.push({ code: "too_large", path: ["queries"] });

  const tooMany = (args: object = {}) => Object.keys(args).length > MAX_ARGS;
  for (const [name, { args }] of Object.entries(queries)) {
    if (tooMany(args)) issues.push({ code: "too_large", path: ["queries", name, "args"] });
  }

  const seen = new Set<string>();
  const parents = new Set<string>();
  /** Returns how many components it draws. `inRow`: pointers lead into a row, so they name no query. */
  const visit = (id: string, depth: number, inRow: boolean): number => {
    const n = at.get(id);
    const c = n === undefined ? undefined : components[n];
    if (n === undefined || c === undefined) return 0;
    const report = (code: IssueCode, path: Path = []) =>
      issues.push({ code, path: ["components", n, ...path], component: id });
    seen.add(id);
    parents.add(id);
    if (depth === MAX_SURFACE_DEPTH + 1) report("too_deep");
    if (c.component === "Button" && tooMany(c.args)) report("too_large", ["args"]);
    if (!inRow) {
      for (const { pointer, path } of pointersOf(c)) {
        if (!Object.hasOwn(queries, pointer.split("/")[1] ?? "")) report("undeclared_query", path);
      }
    }
    let inside = 0;
    for (const child of childrenOf(c)) {
      if (!at.has(child.id)) report("unknown_component", child.path);
      else if (parents.has(child.id)) report("cycle", child.path);
      else if (seen.has(child.id)) report("used_twice", child.path);
      else inside += visit(child.id, depth + 1, inRow || c.component === "List");
    }
    parents.delete(id);
    if (c.component === "List") inside *= c.max_rows ?? MAX_ROWS;
    if (c.component === "Agenda") inside = c.max_rows ?? MAX_ROWS;
    if (1 + inside <= MAX_DRAWN) return 1 + inside;
    report("too_large");
    return 1; // Only the component that passes the limit is reported, not everything around it.
  };
  visit(root, 1, false);
  if (!at.has(root)) return issues;

  // What the root does not reach is never drawn. Report the top of each loose part, and the cycles among the rest.
  const held = new Set(components.flatMap((c) => childrenOf(c).map((child) => child.id)));
  for (const [id, n] of at) {
    if (seen.has(id) || held.has(id)) continue;
    issues.push({ code: "unused_component", path: ["components", n], component: id });
    visit(id, 1, true);
  }
  for (const id of at.keys()) if (!seen.has(id)) visit(id, 1, true);
  return issues;
}

// Every JSON Schema 2020-12 keyword that can hold an object or a list. Any other one that does is refused, so a
// field cannot hide under a keyword this file does not know.
/** Maps from a name to a schema; the first two declare fields. */
const FIELD_MAPS = ["properties", "patternProperties"];
const SCHEMA_MAPS = [...FIELD_MAPS, "$defs", "dependentSchemas"];
/** One schema or a list of them. */
const SCHEMAS =
  "items prefixItems contains additionalProperties propertyNames unevaluatedItems unevaluatedProperties allOf anyOf oneOf not if then else contentSchema".split(
    " ",
  );
/** Plain data, never a schema; `x-` annotations are too. */
const DATA = "enum const default examples type required dependentRequired $vocabulary".split(" ");
/** Only these targets are sure to be walked. No `%`: a decoded `/` would point somewhere else. */
const LOCAL_REF = /^#(?:\/\$defs\/[^/%]+)?$/;
/** Together these bound the memory that issues take, since each holds its whole path. */
const MAX_ISSUES = 100;
const MAX_DEPTH = 128;

interface Node {
  value: unknown;
  key: string | number;
  depth: number;
  parent?: Node;
}

function pathOf(node: Node): (string | number)[] {
  const path: (string | number)[] = [];
  for (let n = node; n.parent; n = n.parent) path.push(n.key);
  return path.reverse();
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Check that every field a JSON Schema declares has a data class (C-04). For schemas that arrive at run time, such
 * as an `entity_type` object; tools/spec-lint covers specs/dist. No issues does not mean that all data is classed:
 * an object that allows additional properties can still hold undeclared ones.
 */
export function validateDataClasses(schema: unknown): Issue[] {
  if (!isObject(schema)) return [{ code: "invalid_type", path: [] }];
  const issues: Issue[] = [];
  const report = (code: IssueCode, node: Node) => {
    if (issues.length < MAX_ISSUES) issues.push({ code, path: pathOf(node) });
  };
  const childOf = (parent: Node, key: string | number, value: unknown): Node => ({
    value,
    key,
    depth: parent.depth + 1,
    parent,
  });
  // A loop, not recursion: deep input must not overflow the stack.
  const queue: Node[] = [{ value: schema, key: "", depth: 0 }];
  for (const node of queue) {
    if (issues.length >= MAX_ISSUES) break;
    if (typeof node.value !== "object" || node.value === null) continue;
    if (node.depth > MAX_DEPTH) {
      report("too_deep", node);
      continue;
    }
    if (Array.isArray(node.value)) {
      for (const [key, value] of node.value.entries()) queue.push(childOf(node, key, value));
      continue;
    }
    for (const [key, value] of Object.entries(node.value)) {
      const child = childOf(node, key, value);
      if (key === "$ref") {
        if (typeof value !== "string" || !LOCAL_REF.test(value)) report("unsupported_ref", child);
      } else if (key === "$dynamicRef" || key === "$recursiveRef") {
        report("unsupported_ref", child);
      } else if (SCHEMA_MAPS.includes(key)) {
        if (!isObject(value)) {
          report("invalid_type", child);
          continue;
        }
        for (const [name, definition] of Object.entries(value)) {
          const entry = childOf(child, name, definition);
          queue.push(entry);
          if (!FIELD_MAPS.includes(key)) continue;
          const dataClass = isObject(definition) ? definition[DATA_CLASS_KEY] : undefined;
          if (dataClass === undefined) report("missing_data_class", entry);
          else if (!DataClass.safeParse(dataClass).success) report("unknown_data_class", entry);
        }
      } else if (SCHEMAS.includes(key)) {
        queue.push(child);
      } else if (typeof value === "object" && value !== null) {
        if (!DATA.includes(key) && !key.startsWith("x-")) report("unsupported_keyword", child);
      }
    }
  }
  return issues;
}
