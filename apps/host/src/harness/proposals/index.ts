/**
 * hostd module `harness/proposals`: changes to the user's records that an agent suggests and the user decides about.
 * Owning workstream: WS02. Constraints: C-04, C-13, C-19.
 * Architecture: docs/architecture/04-tools-permissions-hooks.md, ADR-0051 (see CONSTRAINTS.md for rules).
 */
import { createHash } from "node:crypto";
import type { DataClass, LogEvent, Proposal } from "@hn/spec-schema";
import { validate } from "@hn/validate";
import {
  type EventLog,
  type Found,
  isVisibleField,
  Records,
  type Store,
  StoreError,
  strictest,
} from "../../store/index";
import type { RunRecord } from "../dispatch/index";

type Change = Proposal["changes"][number];
type Ref = { type?: string; id: string };

export interface ProposalsOptions {
  store: Store;
  /** The log of `store`, with `entityProjector` among its projectors. */
  log: EventLog;
  /** A new id and time for each event. */
  stamp: () => Pick<LogEvent, "id" | "clock">;
}

/** The run that suggests it, and the most private class that it may see. */
export interface Author {
  readonly run: Pick<RunRecord, "mark" | "untrusted">;
  readonly limit: DataClass;
}

/** Why nothing can be changed. It names a change by its place, and otherwise only what the author wrote itself. */
export interface Problem {
  error:
    | "no_changes"
    | "not_found"
    | "above_clearance"
    | "money"
    | "body_ref"
    | "refused"
    | "stale";
  change?: number;
  id?: string;
  field?: string;
}

/** The most private class that the outcome depends on. */
type Outcome<T> = { dataClass: DataClass } & ({ problem: Problem } | T);

/** Payments and bookings (C-13). A budget and a trip are plans. */
const MONEY: Readonly<Record<string, string>> = { transaction: "transaction", trip: "booking" };
const isMoney = (type: string, kind: unknown) => Object.hasOwn(MONEY, type) && MONEY[type] === kind;

/** Whether the arguments themselves say that it is about money. hostd looks at the stored records in `check`. */
export const saysMoney = ({ changes }: Proposal): boolean =>
  changes.some((c) => c.op !== "delete" && isMoney(c.type, c.fields.kind));

const isRef = (value: object): value is Required<Ref> => {
  const { type, id } = value as Partial<Ref>;
  return Object.keys(value).length === 2 && typeof type === "string" && typeof id === "string";
};
/** Every ref in the fields of a change. They have passed the spec, so they are not deep. */
function refsIn(value: unknown): Ref[] {
  if (typeof value !== "object" || value === null) return [];
  return isRef(value) ? [value] : Object.values(value).flatMap(refsIn);
}
const fieldsOf = (change: Change): Record<string, unknown> =>
  change.op === "delete" ? {} : change.fields;
/** Every record that a change names: the one that it changes, those that it points to and those that it rests on. */
const namedIn = (change: Change): Ref[] => [
  ...(change.op === "create" ? [] : [{ type: change.type, id: change.id }]),
  ...refsIn(fieldsOf(change)),
  ...change.based_on.map((id) => ({ id })),
];

/** The first of these that a record has says best which one it is. */
const NAMES = ["title", "label", "names", "target", "merchant", "category", "channel", "kind"];
/** The host's own marks. */
const HIDDEN = ["id", "data_class", "trust", "provenance", "created_at", "updated_at"];
const MAX_SHOWN = 300;
/** JSON, and not all of a long one. */
function shown(value: unknown): string {
  const text = JSON.stringify(value);
  return text.length > MAX_SHOWN
    ? `${text.slice(0, MAX_SHOWN)}… (${text.length} characters)`
    : text;
}

/** A record as the user sees it in a Proposal. */
export interface ShownRecord {
  type: string;
  name: string;
  /** The old values of the fields that change, or all fields of a record that would be deleted. As JSON text. */
  old: Record<string, string>;
}

export class Proposals {
  readonly #options: ProposalsOptions;
  readonly #records: Records;

  constructor(options: ProposalsOptions) {
    this.#options = options;
    this.#records = new Records(options.store);
  }

  /** What stands in the way of the Proposal, before the user hears of it. `basis` is what a yes is bound to. */
  check(proposal: Proposal, author: Author): Outcome<{ basis: string }> {
    const { changes } = proposal;
    if (changes.length === 0) return { problem: { error: "no_changes" }, dataClass: "shareable" };
    const { found, missing } = this.#named(proposal, author.limit);
    // The same for an id that never existed, one that was deleted and one that the run may not see.
    if (missing) return { problem: missing, dataClass: "shareable" };
    const dataClass = strictest(found.map((record) => record.dataClass));
    for (const [change, item] of changes.entries()) {
      const stop = (error: Problem["error"], field?: string) => ({
        problem: { error, change, ...(field && { field }) },
        dataClass,
      });
      const { type } = item;
      const fields = fieldsOf(item);
      const old =
        item.op === "create" ? undefined : found.find((f) => f.type === type && f.id === item.id);
      if (isMoney(type, old?.row.kind) || isMoney(type, fields.kind)) return stop("money");
      // hostd alone says where the text of a document is.
      if (type === "document" && (item.op === "create" || Object.hasOwn(fields, "body_ref"))) {
        return stop("body_ref");
      }
      // The run cannot know what it would overwrite.
      const hidden = Object.keys(fields).find((name) => !isVisibleField(type, name, author.limit));
      if (old && hidden) return stop("above_clearance", hidden);
      if (!this.#fits(this.#eventOf(item, author))) return stop("refused");
    }
    return { basis: basisOf(found), dataClass };
  }

  /** Makes every change, or none. `basis` is the one that the user said yes to. */
  apply(
    proposal: Proposal,
    author: Author,
    basis: string,
  ): Outcome<{ records: { op: Change["op"]; type: string; id: string }[] }> {
    const now = this.check(proposal, author);
    if ("problem" in now || now.basis !== basis) {
      return { problem: { error: "stale" }, dataClass: now.dataClass };
    }
    const events = proposal.changes.map((change) => this.#eventOf(change, author));
    this.#options.log.append(events);
    const records = proposal.changes.map(({ op, type }, n) => ({
      op,
      type,
      id: (events[n] as LogEvent).entity_ref.id,
    }));
    return { records, dataClass: now.dataClass };
  }

  /** For the user, who may see everything: the records that the Proposal names, by id, and whether one has changed. */
  view(proposal: Proposal, basis: string | undefined) {
    const { found } = this.#named(proposal, "local_only");
    const records: Record<string, ShownRecord> = {};
    for (const { type, id, row } of found) {
      const change = proposal.changes.find((c) => c.op !== "create" && c.id === id);
      const kept = Object.entries(row).filter(
        ([name]) =>
          !HIDDEN.includes(name) &&
          (change?.op === "delete" || (change && Object.hasOwn(fieldsOf(change), name))),
      );
      const name = NAMES.map((key) => row[key]).find((value) => value !== undefined);
      records[id] = {
        type,
        name: shown(Array.isArray(name) ? name[0] : (name ?? type)),
        old: Object.fromEntries(kept.map(([key, value]) => [key, shown(value)])),
      };
    }
    return { records, isStale: basisOf(found) !== basis };
  }

  /** The records that it names, each once. `missing` is about the first that the reader cannot see. */
  #named({ changes }: Proposal, limit: DataClass): { found: Found[]; missing?: Problem } {
    const all = new Map<string, Found[]>();
    let missing: Problem | undefined;
    for (const [change, item] of changes.entries()) {
      for (const ref of namedIn(item)) {
        const key = `${ref.type ?? ""} ${ref.id}`;
        const found = all.get(key) ?? this.#records.find(ref, limit);
        all.set(key, found);
        if (found.length === 0) missing ??= { error: "not_found", change, id: ref.id };
      }
    }
    const each = new Map([...all.values()].flat().map((f) => [`${f.type} ${f.id}`, f]));
    return { found: [...each.values()], ...(missing && { missing }) };
  }

  #eventOf(change: Change, { run }: Author): LogEvent {
    const { id, clock } = this.#options.stamp();
    const { op, type } = change;
    const verb = { create: "created", update: "updated", delete: "deleted" }[op];
    // Rows of these types are always private.
    const isPrivate = type === "document" || type === "transaction";
    return {
      id,
      clock,
      source: "propose",
      kind: `${type}.${verb}`,
      entity_ref: { type, id: op === "create" ? id : change.id },
      payload: fieldsOf(change),
      provenance: { source: "propose" },
      // The yes of the user does not make the text theirs (C-19), and it can carry whatever the run has seen (C-04).
      trust: run.untrusted ? "untrusted" : "system",
      data_class: isPrivate ? "local_only" : run.mark,
    };
  }

  #fits(event: LogEvent): boolean {
    try {
      this.#options.log.tryOut([event]);
      return true;
    } catch (e) {
      const isRefused =
        e instanceof StoreError &&
        (e.code === "store.event_refused" || e.code === "store.invalid_event");
      if (isRefused) return false;
      throw e;
    }
  }
}

/** Changes when any of the records does. */
function basisOf(found: readonly Found[]): string {
  const parts = found.map(({ type, id, body }) => JSON.stringify([type, id, body])).sort();
  return `sha256:${createHash("sha256").update(parts.join("\n")).digest("hex")}`;
}

/** The Proposal in the arguments of a call, or where they break the spec. */
export function parseProposal(args: unknown) {
  const parsed = validate("tool-args-propose", args);
  return parsed.ok ? { proposal: parsed.value as Proposal } : { issues: parsed.issues };
}
