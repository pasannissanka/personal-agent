import {
  type DataClass,
  type Surface,
  Timestamp,
  UI_CATALOG,
  type UiComponentName,
  type UiGap,
  type UiState,
  type UiTextVariant,
  type UiTone,
} from "@hn/spec-schema";
import { formatValue, type Region, readText } from "./format";
import { type Finding, lintSurface, type SurfaceCheck, type SurfaceRegistry } from "./lint";
import { type QueryResult, type Reading, readRows, readValue, type Scope } from "./values";

/** `key` is unique in the tree, also for the components that a List draws for each row. */
interface Base<N extends UiComponentName> {
  component: N;
  key: string;
  state: UiState;
  /** Set only in the state `stale`, and for a list that was already empty then: the time its data is from. */
  staleSince?: string;
}
type Tone = { tone: UiTone };
type Children = { children: Drawn[] };
/** `more`: how many rows are not drawn. */
type Rows = { empty: string; more: number };

export interface AgendaItem {
  key: string;
  start?: string;
  end?: string;
  title?: string;
}

/** One component with plain values, ready to draw. Its text is data: draw it as text only (C-15, C-29). */
export type Drawn =
  | (Base<"Stack"> & Children & { gap: UiGap })
  | (Base<"Section"> & Children & { title: string })
  | (Base<"Card"> & Children & Tone & { title?: string })
  | (Base<"List"> & Children & Rows)
  | (Base<"Text"> & Tone & { text: string; variant: UiTextVariant })
  | (Base<"Badge"> & Tone & { text: string })
  | (Base<"Stat"> & Tone & { label: string; value: string; unit?: string })
  | (Base<"Progress"> & Tone & { label: string; value: number; max: number })
  | (Base<"Agenda"> & Rows & { items: AgendaItem[] })
  | (Base<"Button"> & {
      label: string;
      command: string;
      args: Record<string, string | number | boolean>;
      emphasis: "primary" | "secondary" | "quiet";
    });

export interface ResolveOptions {
  check: SurfaceCheck;
  registry?: SurfaceRegistry;
  /** By the names in `queries` of the surface. */
  results: Readonly<Record<string, QueryResult>>;
  region: Region;
  /** The components that the client can draw. Without it: all of the catalog. */
  knows?: ReadonlySet<string>;
}

export type Resolved =
  /** `dataClass`: the strictest class of the results that the surface binds to (C-04); shareable when there is none. */
  | { ok: true; title: string; root: Drawn; dataClass: DataClass }
  | { ok: false; findings: Finding[] };

/** Together with the check, these hold whatever the results are. */
const MAX_DRAWN = 2000;
const MAX_DEPTH = 16;
const MAX_ROWS = 50;
const MAX_SORTED = 500;
const MAX_TEXT = 2000;

/** Classes from the loosest to the strictest. */
const STRICTNESS: readonly DataClass[] = ["shareable", "pseudonymizable", "local_only"];

const cut = (text: string) => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text);

/** Turn a surface and the results of its queries into a tree of plain values. One that fails the check gives only findings. */
export function resolveSurface(body: unknown, options: ResolveOptions): Resolved {
  const { check, registry, results, region, knows } = options;
  const linted = lintSurface(body, { check, registry });
  if (!linted.ok) return linted;
  const surface = linted.value;
  const byId = new Map(surface.components.map((c) => [c.id, c]));
  let drawn = 0;

  /** The state of a component that shows these. */
  const take = <T>(...readings: Reading<T>[]): { state: UiState; staleSince?: string } => {
    let staleSince: string | undefined;
    let missing = false;
    for (const read of readings) {
      if (read.state === "missing") {
        missing = true;
        continue;
      }
      if (read.state === "stale" && (staleSince === undefined || read.staleSince < staleSince)) {
        staleSince = read.staleSince;
      }
    }
    if (missing) return { state: "missing" };
    return staleSince === undefined ? { state: "ready" } : { state: "stale", staleSince };
  };
  type Words = Extract<Surface["components"][number], { component: "Text" }>["text"];
  const textOf = (
    scope: Scope,
    words: Words,
  ): { text: string; state: UiState; staleSince?: string } => {
    if (typeof words === "string") return { text: words, state: "ready" };
    const read = readText(scope, words, region);
    return { text: read.state === "missing" ? "" : cut(read.value), ...take(read) };
  };

  const draw = (id: string, scope: Scope, prefix: string, depth: number): Drawn[] => {
    const c = byId.get(id);
    if (c === undefined || depth > MAX_DEPTH || drawn >= MAX_DRAWN) return [];
    drawn++;
    const key = prefix + id;
    const childrenOf = (ids: readonly string[]) =>
      ids.flatMap((child) => draw(child, scope, prefix, depth + 1));
    const node = (): Drawn => {
      switch (c.component) {
        case "Stack":
          return {
            component: "Stack",
            key,
            state: "ready",
            gap: c.gap ?? "m",
            children: childrenOf(c.children),
          };
        case "Section":
          return {
            component: "Section",
            key,
            state: "ready",
            title: c.title,
            children: childrenOf(c.children),
          };
        case "Card": {
          const title = c.title === undefined ? undefined : textOf(scope, c.title);
          const { text, ...state } = title ?? { text: undefined, state: "ready" as const };
          return {
            component: "Card",
            key,
            ...state,
            ...(text === undefined ? {} : { title: text }),
            tone: c.tone ?? "neutral",
            children: childrenOf(c.children),
          };
        }
        case "Text":
          return {
            component: "Text",
            key,
            ...textOf(scope, c.text),
            variant: c.variant ?? "body",
            tone: c.tone ?? "neutral",
          };
        case "Badge":
          return { component: "Badge", key, ...textOf(scope, c.text), tone: c.tone ?? "neutral" };
        case "Stat": {
          const { text, ...state } = textOf(scope, c.value);
          return {
            component: "Stat",
            key,
            ...state,
            label: c.label,
            value: text,
            ...(c.unit === undefined ? {} : { unit: c.unit }),
            tone: c.tone ?? "neutral",
          };
        }
        case "Progress": {
          const value = readNumber(scope, c.value.path);
          const max: Reading<number> =
            typeof c.max === "number"
              ? { state: "ready", value: c.max, dataClass: "shareable" }
              : readNumber(scope, c.max.path);
          // There is no share of nothing.
          const state =
            max.state !== "missing" && max.value <= 0
              ? take({ state: "missing" })
              : take(value, max);
          return {
            component: "Progress",
            key,
            ...state,
            label: c.label,
            value: value.state === "missing" ? 0 : value.value,
            max: max.state === "missing" ? 0 : max.value,
            tone: c.tone ?? "neutral",
          };
        }
        case "Button": {
          const args: Record<string, string | number | boolean> = {};
          let complete = true;
          for (const [name, arg] of Object.entries(c.args ?? {})) {
            if (typeof arg !== "object") {
              args[name] = arg;
              continue;
            }
            const read = readValue(scope, arg.path);
            const value = read.state === "missing" ? undefined : read.value;
            if (
              typeof value === "string" ||
              typeof value === "number" ||
              typeof value === "boolean"
            ) {
              args[name] = value;
            } else complete = false;
          }
          return {
            component: "Button",
            key,
            // A command with half of its arguments could do something else than the label says.
            state: complete ? "ready" : "disabled",
            label: c.label,
            command: c.command,
            args: complete ? args : {},
            emphasis: c.emphasis ?? "secondary",
          };
        }
        case "List": {
          const read = readRows(scope, c.rows.path);
          const base = { component: "List", key, empty: c.empty } as const;
          if (read.state === "empty" || read.state === "missing")
            return { ...base, ...read, children: [], more: 0 };
          const children: Drawn[] = [];
          let rows = 0;
          for (const row of read.value.slice(0, c.max_rows ?? MAX_ROWS)) {
            if (drawn >= MAX_DRAWN) break;
            children.push(...draw(c.item, { row }, `${key}/${rows}/`, depth + 1));
            rows++;
          }
          return { ...base, ...take(read), children, more: read.value.length - rows };
        }
        case "Agenda": {
          const read = readRows(scope, c.rows.path);
          const base = { component: "Agenda", key, empty: c.empty } as const;
          if (read.state === "empty" || read.state === "missing")
            return { ...base, ...read, items: [], more: 0 };
          const items = byStart(read.value.slice(0, MAX_SORTED))
            .slice(0, Math.min(c.max_rows ?? MAX_ROWS, MAX_DRAWN - drawn))
            .map((row, n) => agendaItem(row, `${key}/${n}`, region));
          drawn += items.length;
          return { ...base, ...take(read), items, more: read.value.length - items.length };
        }
      }
    };
    return [knows ? known(node(), knows, region) : node()];
  };

  const [root] = draw(surface.root, { queries: results }, "", 1);
  if (root === undefined) {
    // Only when `check` let a surface without its root pass.
    const hint = "Set `root` to the id of the component that holds all others.";
    return { ok: false, findings: [{ code: "missing_root", path: ["root"], hint }] };
  }
  // Also of a result that is empty or lacks a value: that is something to know too.
  const classes = Object.keys(surface.queries).flatMap((name) =>
    Object.hasOwn(results, name) ? [results[name]?.dataClass] : [],
  );
  const dataClass = STRICTNESS.findLast((c) => classes.includes(c)) ?? "shareable";
  return { ok: true, title: surface.title, root, dataClass };
}

function readNumber(scope: Scope, path: string): Reading<number> {
  const read = readValue(scope, path);
  if (read.state === "missing" || typeof read.value !== "number" || !Number.isFinite(read.value)) {
    return { state: "missing" };
  }
  return { ...read, value: read.value };
}

/** In the order of their start. Rows without a time stay, at the end: a row that is not shown would be a silent loss. */
function byStart(rows: QueryResult[]): QueryResult[] {
  const time = (row: QueryResult) => {
    const read = readValue({ row }, "/start");
    return read.state !== "missing" && Timestamp.safeParse(read.value).success
      ? Date.parse(read.value as string)
      : Number.MAX_SAFE_INTEGER;
  };
  return rows
    .map((row) => ({ row, at: time(row) }))
    .sort((a, b) => a.at - b.at)
    .map(({ row }) => row);
}

/** Times as text. A plan block has no title, only the name of its kind. */
function agendaItem(row: QueryResult, key: string, region: Region): AgendaItem {
  const text = (path: string, format?: "time") => {
    const read = readText({ row }, { path, format }, region);
    return read.state === "missing" ? undefined : cut(read.value);
  };
  const parts = {
    start: text("/start", "time"),
    end: text("/end", "time"),
    title: text("/title") ?? text("/block_type"),
  };
  return { key, ...Object.fromEntries(Object.entries(parts).filter(([, v]) => v !== undefined)) };
}

/** Replace a component by its fallback in the catalog until the client knows it (ADR-0010). */
function known(node: Drawn, knows: ReadonlySet<string>, region: Region): Drawn {
  let at = node;
  while (!knows.has(at.component) && UI_CATALOG[at.component].fallback !== null)
    at = simpler(at, region);
  return at;
}

/** The same content in the fallback component. */
function simpler(node: Drawn, region: Region): Drawn {
  const { key, state, staleSince } = node;
  const age = { state, ...(staleSince === undefined ? {} : { staleSince }) };
  const words = (
    part: string,
    text: string,
    variant: UiTextVariant,
    from: Partial<typeof age> = {},
  ): Drawn => ({
    component: "Text",
    key: `${key}:${part}`,
    state: "ready",
    ...from,
    text,
    variant,
    tone: "neutral",
  });
  const stack = (children: Drawn[]): Drawn => ({
    component: "Stack",
    key,
    state: "ready",
    gap: "s",
    children,
  });
  switch (node.component) {
    case "Section":
      return stack([words("title", node.title, "heading"), ...node.children]);
    case "Card":
      return stack([
        ...(node.title === undefined ? [] : [words("title", node.title, "heading", age)]),
        ...node.children,
      ]);
    case "List": {
      if (state === "empty") return stack([words("empty", node.empty, "body")]);
      if (state === "missing") return stack([words("rows", "", "body", age)]);
      const more = node.more > 0 ? [words("more", `+${node.more}`, "caption")] : [];
      return stack([...node.children, ...more]);
    }
    case "Badge":
      return { component: "Text", key, ...age, text: node.text, variant: "label", tone: node.tone };
    case "Stat": {
      const value = node.unit === undefined ? node.value : `${node.value} ${node.unit}`;
      const text = `${node.label}: ${state === "missing" ? "–" : value}`;
      return { component: "Text", key, ...age, text, variant: "body", tone: node.tone };
    }
    case "Progress": {
      const number = (value: number) => formatValue(value, "number", region) ?? "";
      const value = state === "missing" ? "" : `${number(node.value)} / ${number(node.max)}`;
      return { component: "Stat", key, ...age, label: node.label, value, tone: node.tone };
    }
    case "Agenda": {
      const { empty, more } = node;
      const children = node.items.map(({ key: item, start, end, title }): Drawn => {
        const part = (name: string, text: string, variant: UiTextVariant): Drawn => ({
          component: "Text",
          key: `${item}:${name}`,
          state: "ready",
          text,
          variant,
          tone: "neutral",
        });
        const time = [start, end].filter((t) => t !== undefined).join("–");
        return {
          component: "Stack",
          key: item,
          state: "ready",
          gap: "xs",
          children: [
            ...(time ? [part("time", time, "caption")] : []),
            ...(title === undefined ? [] : [part("title", title, "body")]),
          ],
        };
      });
      return { component: "List", key, ...age, empty, more, children };
    }
    // The words stay, but nothing can be pressed.
    case "Button":
      return {
        component: "Text",
        key,
        state: "ready",
        text: node.label,
        variant: "label",
        tone: "neutral",
      };
    default:
      return node;
  }
}
