/** What Approvals says. Each trouble says whether something was done, and has a next step. */
import type { CoreToolName } from "@hn/spec-schema";
import type { Refusal, Say } from "../ask/words";
import type { Approval, Decision } from "./desk";

/** What the call is about, after the name of the agent. The exact name of the tool stands below it. */
export function wants(tool: string): string {
  if (Object.hasOwn(TOOLS, tool)) return `wants to ${TOOLS[tool as CoreToolName]}`;
  const [, from, name] = tool.split("__");
  return from && name ? `wants to use ${name} of ${from}` : `wants to use ${tool}`;
}
const TOOLS: Partial<Record<CoreToolName, string>> = {
  propose: "change your records",
  memory: "use its notes",
  run_skill_script: "run a skill",
  run_subagent: "hand work to another agent",
  propose_pack: "draft a pack",
};

export const RISKS: Record<Approval["risk"], string> = {
  read: "It only reads.",
  draft: "It writes a draft and sends nothing.",
  reversible: "It changes something that can be changed back by hand.",
  irreversible: "It cannot be undone.",
};

export const SAID = {
  gone: [
    "This does not wait any more",
    "Nothing was done from here. It was decided elsewhere, or its run has ended.",
  ],
  changed: [
    "This has changed while you looked at it",
    "Nothing was done. Read it again, and then decide.",
  ],
  kept: [
    "Your node has your decision, but no agent could start",
    "Try again. If that does not help, choose Stop and then Start in the menu of the tray icon: the run then goes on with your decision.",
  ],
  restarted: [
    "Your node is back, and it has your decision",
    "The run goes on with it by itself. If Ask shows nothing new, try again.",
  ],
  taken: [
    "Your node had your decision already",
    "The run has gone on with it, or has ended. Look in Ask.",
  ],
  notSent: ["Your decision was not sent", "Nothing was done. Decide again when your node runs."],
  notHeard: ["Your node did not take your decision", "Nothing was decided. Decide again."],
  yes: ["You said yes", "The run goes on. Its answer will be in Ask."],
  staleYes: [
    "You said yes, but nothing was changed",
    "A record had changed since the agent asked. The run goes on, and the agent can ask again.",
  ],
  no: [
    "You said no",
    "This will not be done. The run goes on without it, and its answer will be in Ask.",
  ],
} as const satisfies Record<string, Say>;

/** hostd may have this decision, and no list has shown it yet. */
export const maybe = (sent: Decision): Say => [
  `Your node did not say whether it has your ${WORD[sent]}`,
  "This page finds out by itself when your node answers again.",
];
export const probably = (sent: Decision): Say => [
  `Your node did not say that it has your ${WORD[sent]}`,
  "This does not wait any more, so it probably has. Look in Ask how the run goes on.",
];
const WORD: Record<Decision, string> = { approved: "yes", rejected: "no" };

export function whyNotDecided({ code, detail }: Refusal): Say {
  switch (code) {
    case "busy":
      return [
        "Your node works on another question",
        "Nothing was decided. Decide again when that one is done.",
      ];
    case "no_routing":
      return [
        "No model is set up",
        "Nothing was decided. Choose Stop in the menu of the tray icon, run “hn setup” in a terminal, and choose Start.",
      ];
    default:
      return [
        "Your node refused the decision",
        `Nothing was decided. The code is ${detail ?? code}.`,
      ];
  }
}
