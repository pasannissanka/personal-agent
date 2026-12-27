/** A Proposal in plain words, for the user who decides about it (ADR-0051). */
import type { Proposal } from "@hn/spec-schema";
import type { ShownRecord } from "../harness/proposals/index";

interface ShownProposal extends Proposal {
  /** The records that it names, by id, as they are now. */
  records: Record<string, ShownRecord>;
  is_stale: boolean;
}

/** hostd adds `records` only to a Proposal that has passed its spec. */
export const isShownProposal = (args: object): args is ShownProposal => "records" in args;

const VERBS = { create: "Add", update: "Change", delete: "Delete" };

/**
 * One line for each thing, without its indent. Every text of a record or of the agent is JSON, so that it cannot look
 * like a line of ours.
 */
export function proposalLines({ summary, changes, records, is_stale }: ShownProposal): string[] {
  const nameOf = (id: string) => {
    const record = Object.hasOwn(records, id) ? records[id] : undefined;
    return record ? `${words(record.type)} ${record.name} (${id})` : id;
  };
  /** JSON, with the name of each record that it points to. */
  const textOf = (value: unknown): string => {
    const text = JSON.stringify(value);
    const ids = Object.keys(records).filter((id) => text.includes(`"id":"${id}"`));
    return ids.length === 0 ? text : `${text}, that is ${ids.map(nameOf).join(" and ")}`;
  };
  const lines = [`the agent suggests, in its own words: ${JSON.stringify(summary)}`];
  for (const [n, change] of changes.entries()) {
    const { op, type, reason, based_on } = change;
    const old = op === "create" ? {} : (records[change.id]?.old ?? {});
    const what = op === "create" ? `a new ${words(type)}` : `the ${nameOf(change.id)}`;
    lines.push(`${n + 1}. ${VERBS[op]} ${what}`);
    if (op === "delete") {
      for (const [name, value] of Object.entries(old)) lines.push(`   ${name}: ${value}`);
    } else {
      for (const [name, value] of Object.entries(change.fields)) {
        const next = value === null ? "removed" : textOf(value);
        const before = Object.hasOwn(old, name) ? old[name] : "not set";
        lines.push(
          op === "create" ? `   ${name}: ${next}` : `   ${name}: was ${before}, becomes ${next}`,
        );
      }
    }
    lines.push(`   why, in the agent's own words: ${JSON.stringify(reason)}`);
    if (based_on.length > 0) lines.push(`   based on: ${based_on.map(nameOf).join(", ")}`);
  }
  if (is_stale) {
    lines.push(
      "A record in it has changed since the agent asked. A yes changes nothing now; the agent has to ask again.",
    );
  }
  return lines;
}

const words = (type: string) => type.replaceAll("_", " ");
