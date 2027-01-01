/** What Ask says. Each trouble has a next step. The names of the entries are those of the tray (apps/desktop, menu.rs). */
import type { CoreToolName, LocalEvent } from "@hn/spec-schema";
import type { Result } from "../bridge";

/** What is wrong, and what the user can do. */
export type Say = readonly [title: string, next: string];
export type Refusal = Extract<Result, { status: "refused" }>;
type Budget = Extract<Result, { status: "host" }>["budget"];
export type Step = Extract<LocalEvent, { method: "run.progress" }>["params"]["step"];

const RESTART = "In the menu of the tray icon, choose Stop and then Start.";
export const SETUP = "Set up models and budgets";
export const TO_SETUP = `Open Settings and choose “${SETUP}”.`;
const KEPT = "Your text is still in the field.";

const NO_AGENTS: Readonly<Record<string, string>> = {
  "jail.userns_blocked":
    "This system does not let Home Node lock its agents in. On Ubuntu that takes the AppArmor profile that the installer brings: install Home Node again.",
  "jail.bwrap_missing": "Install the package bubblewrap, and try again.",
  "jail.landlock_too_old": "Agents need Linux 6.7 or later. Update your system.",
  "launcher.no_limits":
    "The node was not started as a service. Stop it where it runs, and choose Start in the menu of the tray icon.",
};

/** What to do when no agent can start, by the code of hostd. */
export const whyNoAgents = (code: string | undefined) =>
  `${NO_AGENTS[code ?? ""] ?? RESTART}${code ? ` The code is ${code}.` : ""}`;

export function whyRefused({ code, detail }: Refusal): Say {
  switch (code) {
    case "busy":
      return [
        "Your node works on another question",
        `Send yours again when that one is done. ${KEPT}`,
      ];
    case "no_routing":
      return ["No model is set up", `${TO_SETUP} ${KEPT}`];
    case "no_agent":
      return ["The main agent is missing", `Install Home Node again. ${KEPT}`];
    case "agents_unavailable":
      return ["No agent can start on this computer", `${whyNoAgents(detail)} ${KEPT}`];
    case "stopping":
      return ["Your node is stopping", `Send your question again when it runs. ${KEPT}`];
    case "not_found":
      return [
        "This conversation is gone",
        `It was deleted. If you send your question now, it starts a new one. ${KEPT}`,
      ];
    default:
      return ["Your node refused the question", `The code is ${code}. ${KEPT}`];
  }
}

/** For the codes with which the bridge itself says no. Then hostd has heard nothing. */
export function whyNotSent(code: string): Say {
  if (code === "busy") return ["Too much is still open", `Wait for an answer first. ${KEPT}`];
  return ["Your question was not sent", `Send it again when your node runs. ${KEPT}`];
}

export const SAID = {
  tooLong: [
    "Your text is too long",
    "Up to 65,536 characters fit. Make it shorter and send it again.",
  ],
  unsure: [
    "Your node did not answer",
    "Your question may have arrived. If it did, it shows up here by itself. Otherwise send it again.",
  ],
  answered: [
    "That question is answered already",
    "If its run does not go on, start your node again.",
  ],
  notAnswered: [
    "Your answer was not taken",
    "It is still here. Give it again when your node runs.",
  ],
  answerKept: [
    "Your node has your answer, but no agent could start",
    "Try again. If that does not help, choose Stop and then Start in the menu of the tray icon: the run then goes on with your answer.",
  ],
  waits: [
    "There is nothing to stop now",
    "No agent works on this question while it waits for you. You can start a new conversation instead.",
  ],
  stuck: ["No agent works on this question", `${RESTART} Then it goes on or ends.`],
  notStopped: ["The run was not stopped", "Try again when your node runs."],
  notRead: ["The conversation could not be read", "The page tries again by itself."],
} as const satisfies Record<string, Say>;

/** Under a question. The model does not hear of it (C-04). */
export const WITHHELD =
  "A part of this conversation was left out here, because the model may not see it. The agent does not know that.";

/** Said before a conversation is deleted. `hn conversations delete` says the same. */
export const DELETE = [
  "Delete this conversation?",
  "It is never shown or sent to a model again. If it waits for you, its run ends. Its text stays in the event log of this node, and saved notes stay.",
] as const satisfies Say;

export const DELETED = {
  done: [
    "The conversation is deleted",
    "Its text is still in the event log of this node. Notes that an agent saved are under Memory in Settings.",
  ],
  gone: ["This conversation is gone", "It was deleted already, here or in a terminal."],
  busy: [
    "An agent works in this conversation",
    "Nothing was deleted. Stop the run, or try again when it is done.",
  ],
  notSent: ["Nothing was deleted", "Try again when your node runs."],
  unsure: [
    "Your node did not answer",
    "The conversation may be deleted. If it still stands here when the list is read again, it is not.",
  ],
  refused: (code: string): Say => ["Nothing was deleted", `Try again. The code is ${code}.`],
} as const satisfies Record<string, Say | ((code: string) => Say)>;

/** On the clock and in the time zone of who reads it. */
export const clock = (at: string | number) =>
  new Date(at).toLocaleString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });

/** Says whether the budget for paid models is why a model was refused (ADR-0047). */
export function whyBudget(budget: Budget): Say | undefined {
  if (!budget) return undefined;
  const { window, week } = budget;
  if (!window.limit_usd || !week.limit_usd) {
    return [
      "Paid models are off",
      `They need a budget for 8 hours and one for the week. ${TO_SETUP}`,
    ];
  }
  const spent = [week, window].find((part) => part.spent_usd >= (part.limit_usd ?? 0));
  if (!spent) return undefined;
  const name = spent === week ? "this week" : "these 8 hours";
  const until = typeof spent.resets_at === "string" ? ` on ${clock(spent.resets_at)}` : "";
  return [
    `The budget for ${name} is spent`,
    `It starts again${until}. Until then, ask again with a local model, or set a higher budget. ${TO_SETUP}`,
  ];
}

const FAILURES: Readonly<Record<string, Say>> = {
  LLM_QUEUED: [
    "The model did not answer",
    "Check that your model server runs, or that this computer is online. Then ask again.",
  ],
  LLM_REFUSED: [
    "The model refused the question",
    `Check the model and its key. ${TO_SETUP} Then ask again.`,
  ],
  LLM_BAD_RESPONSE: ["The model gave an answer that nobody can read", "Ask again."],
  MODEL_BEHAVIOR: [
    "The model lost its way",
    "Ask again, in other words or in smaller steps. A larger model does this less often.",
  ],
  MAX_TURNS: ["The agent took too many steps", "Ask again in smaller steps."],
  "run.stopped": [
    "The run was cut off",
    "Your node or its agent stopped before the end. Ask again.",
  ],
};

export function whyFailed(code: string): Say {
  const [title, next] = FAILURES[code] ?? ["The run failed", "Ask again."];
  return [title, `${next} The code is ${code}.`];
}

/** `day-planner` as `Day planner`. An agent of the user can have any name, so it stays recognisable. */
export function agentName(id: string): string {
  if (id === "coordinator") return "Main agent";
  const words = id.replace(/[_-]+/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const TOOLS: Record<CoreToolName, string> = {
  query: "looks in your records",
  get_entity: "reads one of your records",
  search: "searches your records",
  propose: "prepares a change of your records",
  solve: "works out a schedule",
  memory: "uses its notes",
  skill: "reads a skill",
  run_skill_script: "runs a skill",
  ask_user: "asks you something",
  run_subagent: "hands work to another agent",
  propose_pack: "drafts a pack",
  catalog_search: "searches the catalog",
  catalog_get: "reads the catalog",
  validate_pack: "checks a pack",
};

export function stepText(step: Step): string {
  if (step.kind === "model") return "is thinking";
  if (Object.hasOwn(TOOLS, step.tool)) return TOOLS[step.tool as CoreToolName];
  const [, from, tool] = step.tool.split("__");
  return from && tool ? `uses ${tool} of ${from}` : `uses ${step.tool}`;
}

export function duration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const [h, m, s] = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
  if (h > 0) return `${h} h ${m} min`;
  return m > 0 ? `${m} min ${s} s` : `${s} s`;
}

/**
 * A model wrote the text, or a page that somebody pasted. Overrides of the direction could hide what it says, and
 * control characters show as nothing.
 */
export const plain = (text: string) =>
  text.replace(/(?![\n\t])[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, "");
