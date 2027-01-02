/** What Settings says. Where something is missing, it names the next step. */
import type { AgentDefinition, DataClass, ModelTier } from "@hn/spec-schema";
import { validate } from "@hn/validate";
import { agentName, clock, type Refusal, type Say } from "../ask/words";
import type { Host, LocalObject, Note } from "./facts";

export const NO_MODEL: Say = [
  "No model is set up",
  "Choose a model on this computer or a cloud provider, with the button below.",
];

export const TIERS: Record<ModelTier, string> = {
  local: "On this computer",
  small: "Small, for most work",
  large: "Large, for hard work",
  inherit: "The one of the agent that starts it",
};

/** A setup has all tiers. This is how it names the model of one that the user has not set up. */
export const isSetUp = ({ model }: NonNullable<Host["routing"]>["tiers"][number]) =>
  !/^(local|cloud):none$/.test(model);

/** Who may read text of this class (C-04). */
export const CLASSES: Record<DataClass, string> = {
  local_only: "Private: only a model on this computer may read it.",
  pseudonymizable: "Personal: a cloud model may read it, if your setup allows this class.",
  shareable: "Shareable: a cloud model may read it.",
};
export const CLEARANCES: Record<DataClass, string> = {
  local_only: "Everything, private data included.",
  pseudonymizable: "Personal data, but nothing private.",
  shareable: "Only data that is shareable.",
};
export const CEILINGS: Record<AgentDefinition["riskCeiling"], string> = {
  read: "It can only read.",
  draft: "It can write drafts, and sends nothing.",
  reversible: "It can change what can be changed back by hand.",
  irreversible: "It can also do what cannot be undone. Each such call asks you first.",
};

export const usedBy = ({ owner }: Note) =>
  owner === null ? "All agents" : `${agentName(owner)} (${owner})`;
export const whose = ({ author }: LocalObject) =>
  author === "user"
    ? "Yours"
    : author === "vendor"
      ? "Came with Home Node"
      : "Made by an agent of Home Node";

type Budget = NonNullable<Host["budget"]>;
/** Whole cents. Rounds away what is only an error of the sum. */
const cents = (usd: number, round: (value: number) => number) =>
  round(Number((usd * 100).toFixed(6)));
const inCents = (value: number) => `$${(value / 100).toFixed(2)}`;
/** As the user set it, also below a cent. */
export const asSet = (usd: number) =>
  Number(usd.toFixed(2)) === usd ? `$${usd.toFixed(2)}` : `$${usd}`;

/** Never says that less is spent or more is left than it is. As `hn status` says it. */
export function money({ limit_usd: limit, spent_usd: spent }: Budget["window" | "week"]): string {
  const used = `${inCents(cents(spent, Math.ceil))} spent`;
  if (!limit) return `${used}, no budget`;
  const left = cents(limit - spent, Math.floor);
  const rest = spent >= limit ? "nothing" : left === 0 ? "less than $0.01" : inCents(left);
  return `${used}, ${rest} left of ${asSet(limit)}`;
}
export function resets({ limit_usd: limit, resets_at }: Budget["window" | "week"]): string {
  if (typeof resets_at === "string") return `Starts again on ${clock(resets_at)}.`;
  return limit ? "The next paid call starts these 8 hours." : "";
}

/** The agents of this build have these too (see `nodeChecks` of hostd). None of them says what the agent may do. */
const VENDOR_ONLY = new Set(["role", "status", "provenance", "authoredBy"]);
/** Undefined when this app cannot read all of it, so that it never shows less than an agent may do. */
export function readAgent({ author, body }: LocalObject): AgentDefinition | undefined {
  const known =
    author === "vendor"
      ? {
          promptClass: "shareable",
          ...Object.fromEntries(Object.entries(body).filter(([key]) => !VENDOR_ONLY.has(key))),
        }
      : body;
  const checked = validate("agent-definition", known);
  return checked.ok ? (checked.value as AgentDefinition) : undefined;
}

interface Rule {
  effect: string;
  tools: string[] | undefined;
  risk: string[] | undefined;
}
const isTexts = (value: unknown): value is string[] =>
  Array.isArray(value) && value.length > 0 && value.every((one) => typeof one === "string");
/** The rules of one object. Undefined when this app cannot read all of it, so that it never shows a part as the whole. */
export function readRules(body: LocalObject["body"]): Rule[] | undefined {
  if (!Array.isArray(body.rules) || Object.keys(body).length > 1) return undefined;
  const rules: Rule[] = [];
  for (const rule of body.rules as unknown[]) {
    if (typeof rule !== "object" || rule === null) return undefined;
    const { effect, tools, risk, ...rest } = rule as Record<string, unknown>;
    if (typeof effect !== "string" || !Object.hasOwn(EFFECTS, effect)) return undefined;
    if (Object.keys(rest).length > 0 || (tools ?? risk) === undefined) return undefined;
    if (tools !== undefined && !isTexts(tools)) return undefined;
    if (risk !== undefined && !isTexts(risk)) return undefined;
    rules.push({ effect, tools, risk });
  }
  return rules;
}
const EFFECTS: Readonly<Record<string, string>> = {
  ask: "Asks you first",
  deny: "Never allowed",
  allow: "Allowed, unless something stricter applies",
};
export function ruleText({ effect, tools, risk }: Rule): string {
  const calls = risk ? `, only calls of the risk ${risk.join(", ")}` : "";
  return `${EFFECTS[effect]}: ${tools?.join(", ") ?? "every tool"}${calls}`;
}

export const SAID = {
  promoted: ["The note is in use", "Agents read it from their next run on."],
  discarded: [
    "The note is discarded",
    "No agent reads it from its next run on. The log of your node keeps the text.",
  ],
  changed: ["Something else changed this note", "Read again what this list says about it."],
  gone: ["This note is gone", "It was discarded elsewhere, or an agent removed it."],
  notSent: ["Nothing was changed", "Your node did not get it. Try again when it runs."],
  unsure: [
    "Your node did not say whether it did that",
    "Once it answers again, this list shows what is true.",
  ],
} as const satisfies Record<string, Say>;

export function whyNotChanged({ code, detail }: Refusal): Say {
  if (detail === "memory.full") {
    return [
      "Too many notes are in use there",
      "Nothing was changed. Discard one of the notes in use first.",
    ];
  }
  if (code === "stopping") return ["Your node is stopping", "Try again when it runs."];
  return ["Your node refused that", `Nothing was changed. The code is ${detail ?? code}.`];
}
