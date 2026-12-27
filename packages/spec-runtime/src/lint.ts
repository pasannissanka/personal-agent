import { type Surface, type SurfaceComponent, UiFormat } from "@hn/spec-schema";
import { ownValue, partsOf } from "./values";

/** What `validateSurface` of @hn/validate gives. This package cannot import it (C-24), so the caller passes it in. */
export type SurfaceCheck = (
  body: unknown,
) => { ok: true; value: Surface } | { ok: false; issues: SurfaceProblem[] };

export interface SurfaceProblem {
  code: string;
  path: (string | number)[];
  /** The id of the component to repair. */
  component?: string;
}

/** A problem, and for the agent that wrote the surface how to repair it. Can hold names from the surface: never log it (C-26). */
export interface Finding extends SurfaceProblem {
  hint: string;
}

/** What a query gives: one value, named fields, or rows. */
export type Shape = "value" | { fields: Readonly<Record<string, Shape>> } | { rows: Shape };

/** The registered objects that a surface may name, by id. */
export interface SurfaceRegistry {
  queries: Readonly<Record<string, Shape>>;
  commands: ReadonlySet<string>;
}

export type LintResult = { ok: true; value: Surface } | { ok: false; findings: Finding[] };

const MAX_FINDINGS = 100;

const HINTS: Readonly<Record<string, string>> = {
  missing_root: "Set `root` to the id of the component that holds all others.",
  unknown_component: "Add a component with this id, or remove the id here.",
  duplicate_component: "Give each component its own id.",
  used_twice: "A component has one place. Add a copy with another id for the second place.",
  cycle: "A component cannot be inside itself. Remove the id here.",
  unused_component: "Put its id into the `children` of a component, or remove it.",
  too_deep: "Nest less: at most 16 levels.",
  too_large:
    "Draw less: lower `max_rows`, put no list inside a list, and use fewer queries and arguments.",
  undeclared_query: "Start the path with a name from `queries`, or add the query there.",
  unrecognized_keys:
    "Remove the fields that the schema does not have. A surface holds no data, style or code.",
  invalid_union: "Use a component of the catalog, and for a value plain text or a path.",
};
const OTHER_HINT = "Change this field to what the schema `surface` allows.";

const oneOf = (names: Iterable<string>) => {
  const all = [...names];
  if (all.length === 0) return "There is none to use here.";
  return `Use one of: ${all.slice(0, 20).join(", ")}${all.length > 20 ? ", …" : ""}.`;
};

/**
 * Check a surface with `check`, then against the registry: its queries and commands exist, and its pointers lead to
 * fields that the queries have. Without a registry, as in a client, only `check` runs.
 */
export function lintSurface(
  body: unknown,
  { check, registry }: { check: SurfaceCheck; registry?: SurfaceRegistry | undefined },
): LintResult {
  const checked = check(body);
  if (!checked.ok) {
    const findings = checked.issues.slice(0, MAX_FINDINGS).map((issue): Finding => {
      // The schema only says that the whole value is wrong when its format is.
      const path = issue.path.at(-1) === "format" ? issue.path.slice(0, -1) : issue.path;
      if (hasUnknownFormat(at(body, path))) {
        const hint = oneOf(UiFormat.options);
        return { ...issue, code: "unknown_format", path: [...path, "format"], hint };
      }
      const hint = Object.hasOwn(HINTS, issue.code) ? HINTS[issue.code] : undefined;
      return { ...issue, hint: hint ?? OTHER_HINT };
    });
    return { ok: false, findings };
  }
  const findings = registry ? registryFindings(checked.value, registry) : [];
  return findings.length > 0
    ? { ok: false, findings: findings.slice(0, MAX_FINDINGS) }
    : { ok: true, value: checked.value };
}

const at = (body: unknown, path: SurfaceProblem["path"]) =>
  path.reduce((value, key) => ownValue(value, String(key)), body);

function hasUnknownFormat(value: unknown): boolean {
  const format = ownValue(value, "format");
  return format !== undefined && !UiFormat.safeParse(format).success;
}

/** Where a pointer leads, or the name in it that is wrong and the names that are right. */
function follow(shape: Shape, parts: readonly string[]): Shape | { wrong: Iterable<string> } {
  let at = shape;
  for (const part of parts) {
    if (at === "value") return { wrong: [] };
    if ("rows" in at) {
      if (!/^(?:0|[1-9][0-9]*)$/.test(part)) return { wrong: ["0"] };
      at = at.rows;
    } else {
      const next = Object.hasOwn(at.fields, part) ? at.fields[part] : undefined;
      if (next === undefined) return { wrong: Object.keys(at.fields) };
      at = next;
    }
  }
  return at;
}

function registryFindings(surface: Surface, registry: SurfaceRegistry): Finding[] {
  const findings: Finding[] = [];
  /** The results by the name that pointers use. An unknown query is reported once, not for each pointer. */
  const results: Record<string, Shape> = {};
  const unknown = new Set<string>();
  for (const [name, { query }] of Object.entries(surface.queries)) {
    if (Object.hasOwn(registry.queries, query)) results[name] = registry.queries[query] as Shape;
    else {
      unknown.add(name);
      const hint = oneOf(Object.keys(registry.queries));
      findings.push({ code: "unknown_query", path: ["queries", name, "query"], hint });
    }
  }
  const byId = new Map(surface.components.map((c, n) => [c.id, { c, n }]));

  /** `scope` undefined: the rows are not known, because something around them is wrong. */
  const visit = (id: string, scope: Shape | undefined, inRow: boolean): void => {
    const found = byId.get(id);
    if (!found) return;
    const { c, n } = found;
    const report = (code: string, path: (string | number)[], hint: string) =>
      findings.push({ code, path: ["components", n, ...path], component: id, hint });
    /** The shape under a pointer, after a report when it is not `want`. */
    const lead = (prop: (string | number)[], path: string, want: "value" | "rows") => {
      const parts = partsOf(path) ?? [];
      if (scope === undefined || (!inRow && unknown.has(parts[0] ?? ""))) return undefined;
      const to = follow(scope, parts);
      if (to !== "value" && "wrong" in to) {
        report("unknown_field", [...prop, "path"], oneOf(to.wrong));
        return undefined;
      }
      const isRows = to !== "value" && "rows" in to;
      if (want === "rows" ? isRows : to === "value") return to;
      const hint =
        want === "rows"
          ? "Use a path that leads to rows."
          : to === "value" || "rows" in to
            ? "This leads to rows. Show them with a List or an Agenda."
            : `This leads to a record. Go on to one of its fields: ${Object.keys(to.fields).slice(0, 20).join(", ")}.`;
      report("wrong_shape", [...prop, "path"], hint);
      return undefined;
    };

    for (const [prop, value] of boundOf(c)) {
      const to = lead(prop, value.path, "value");
      if (to === undefined || value.format !== "money") continue;
      const parts = partsOf(value.path) ?? [];
      const beside = follow(scope as Shape, [...parts.slice(0, -1), "currency"]);
      if (beside !== "value" || (!inRow && parts.length < 2)) {
        const hint =
          "money needs a field `currency` beside the amount. Without one, use the format number.";
        report("no_currency", [...prop, "format"], hint);
      }
    }
    if (c.component === "Button" && !registry.commands.has(c.command)) {
      report("unknown_command", ["command"], oneOf(registry.commands));
    }
    if (c.component === "List" || c.component === "Agenda") {
      const to = lead(["rows"], c.rows.path, "rows");
      const row = to !== undefined && to !== "value" && "rows" in to ? to.rows : undefined;
      if (c.component === "List") visit(c.item, row, true);
      else if (row !== undefined) {
        const start = follow(row, ["start"]);
        if (start !== "value") {
          report(
            "wrong_shape",
            ["rows", "path"],
            "An Agenda needs rows with a `start`. Use a List for these.",
          );
        }
      }
    }
    if ("children" in c) for (const child of c.children) visit(child, scope, inRow);
  };
  visit(surface.root, { fields: results }, false);
  return findings;
}

/** The pointers to single values of a component, with the property that each is in. */
function boundOf(
  c: SurfaceComponent,
): [(string | number)[], { path: string; format?: UiFormat }][] {
  const props: [(string | number)[], unknown][] = [];
  if (c.component === "Card") props.push([["title"], c.title]);
  if (c.component === "Text" || c.component === "Badge") props.push([["text"], c.text]);
  if (c.component === "Stat" || c.component === "Progress") props.push([["value"], c.value]);
  if (c.component === "Progress") props.push([["max"], c.max]);
  if (c.component === "Button") {
    for (const [name, value] of Object.entries(c.args ?? {})) props.push([["args", name], value]);
  }
  return props.filter(
    (prop): prop is [(string | number)[], { path: string; format?: UiFormat }] =>
      typeof prop[1] === "object" && prop[1] !== null,
  );
}
