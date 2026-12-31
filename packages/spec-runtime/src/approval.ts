/** What waits for the user's yes or no, in plain words (C-13, ADR-0051). `hn approvals` and the app show the same. */
import type { Proposal } from "@hn/spec-schema";

/** A record that a Proposal names, as hostd describes it. */
export interface ShownRecord {
  type: string;
  /** JSON text, as the old values are. */
  name: string;
  /** The old values of the fields that change, or all fields of a record that would be deleted. */
  old: Record<string, string>;
}
export interface ShownProposal extends Proposal {
  /** The records that it names, by id, as they are now. */
  records: Record<string, ShownRecord>;
  is_stale: boolean;
}

/** The Proposal in the arguments of a call. hostd adds `records` only to one that has passed its spec. */
export const proposalOf = (tool: string, args: object): ShownProposal | undefined =>
  tool === "propose" && "records" in args ? (args as ShownProposal) : undefined;

/**
 * For what the user decides about: a character that is not shown, or that changes how others are shown, is written as
 * its code, so that the user sees that it is there.
 */
export const visible = (text: string) =>
  text.replace(
    /(?![\n ])[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\p{Zs}\u2800]/gu,
    (char) =>
      Array.from(
        { length: char.length },
        (_, at) => `\\u${char.charCodeAt(at).toString(16).padStart(4, "0")}`,
      ).join(""),
  );

/** Every text here that came from a record or the agent is JSON, so that it cannot look like words of ours. */
export interface ReadProposal {
  summary: string;
  changes: {
    /** Such as `Change the task "Report" (01…)`. */
    title: string;
    /** `was` is absent for a new record, and `becomes` for one that would be deleted. */
    fields: { name: string; was?: string; becomes?: string }[];
    reason: string;
    /** The records that it rests on. */
    basedOn: string[];
  }[];
  /** A record in it has changed since the agent asked. */
  isStale: boolean;
}

export const STALE =
  "A record in it has changed since the agent asked. A yes changes nothing now; the agent has to ask again.";

const VERBS = { create: "Add", update: "Change", delete: "Delete" };
const TIME = /^"(\d{4}-\d{2}-\d{2}T[^"\\]+)"$/;

/** With `clock`, a time is there a second time, as the clock of the user shows it. */
export function readProposal(
  { summary, changes, records, is_stale }: ShownProposal,
  clock?: (timestamp: string) => string,
): ReadProposal {
  const nameOf = (id: string) => {
    const record = Object.hasOwn(records, id) ? records[id] : undefined;
    return record ? `${words(record.type)} ${record.name} (${id})` : id;
  };
  const timed = (text: string): string => {
    const [, at] = TIME.exec(text) ?? [];
    const isTime = at !== undefined && !Number.isNaN(Date.parse(at));
    return isTime && clock ? `${text}, that is ${clock(at)}` : text;
  };
  /** JSON, with the name of each record that it points to. */
  const textOf = (value: unknown): string => {
    const text = JSON.stringify(value);
    const ids = Object.keys(records).filter((id) => text.includes(`"id":"${id}"`));
    return ids.length === 0 ? timed(text) : `${text}, that is ${ids.map(nameOf).join(" and ")}`;
  };
  return {
    summary: JSON.stringify(summary),
    changes: changes.map((change) => {
      const { op, type, reason, based_on } = change;
      const old = op === "create" ? {} : (records[change.id]?.old ?? {});
      const what = op === "create" ? `a new ${words(type)}` : `the ${nameOf(change.id)}`;
      const fields =
        op === "delete"
          ? Object.entries(old).map(([name, value]) => ({ name, was: timed(value) }))
          : Object.entries(change.fields).map(([name, value]) => {
              const becomes = value === null ? "removed" : textOf(value);
              if (op === "create") return { name, becomes };
              const before = Object.hasOwn(old, name) ? old[name] : undefined;
              return { name, was: before === undefined ? "not set" : timed(before), becomes };
            });
      return {
        title: `${VERBS[op]} ${what}`,
        fields,
        reason: JSON.stringify(reason),
        basedOn: based_on.map(nameOf),
      };
    }),
    isStale: is_stale,
  };
}

/** One line for each thing, without its indent. */
export function proposalLines(proposal: ShownProposal): string[] {
  const { summary, changes, isStale } = readProposal(proposal);
  const lines = [`the agent suggests, in its own words: ${summary}`];
  for (const [n, { title, fields, reason, basedOn }] of changes.entries()) {
    lines.push(`${n + 1}. ${title}`);
    for (const { name, was, becomes } of fields) {
      const isChange = was !== undefined && becomes !== undefined;
      lines.push(`   ${name}: ${isChange ? `was ${was}, becomes ${becomes}` : (was ?? becomes)}`);
    }
    lines.push(`   why, in the agent's own words: ${reason}`);
    if (basedOn.length > 0) lines.push(`   based on: ${basedOn.join(", ")}`);
  }
  if (isStale) lines.push(STALE);
  return lines;
}

const words = (type: string) => type.replaceAll("_", " ");
