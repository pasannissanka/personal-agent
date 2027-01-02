/** What the window for the setup says. Of hostd's answers it uses only codes, numbers and the names of the setup (C-21). */
import type { DataClass } from "@hn/spec-schema";
import type { Refusal, Say } from "../ask/words";
import { TROUBLE } from "../node";
import { asSet, TIERS } from "../settings/words";
import type { Change, Plan, Setup } from "./form";

type Tier = Extract<Setup, { kind: "set" }>["tiers"][number];

/** The strictest data that may go there, and with it all that is looser (C-04). */
const DATA: Record<DataClass, string> = {
  local_only: "The program at this port may get all data, also private.",
  pseudonymizable: "It may get what you type and other personal data, but nothing private.",
  shareable: "It may get only data that may be shared.",
};
const price = (usd: number | null) => (usd === null ? "an unknown price" : asSet(usd));
const where = ({ to, input_usd, output_usd }: Tier) =>
  to.kind === "port"
    ? `on port ${to.port} of this computer, free`
    : input_usd === 0 && output_usd === 0
      ? `at ${to.url}, free`
      : `at ${to.url}, ${price(input_usd)} in and ${price(output_usd)} out for a million tokens`;

/** The models, where they are, what may go there and what it may cost. */
export function describe(setup: Setup): readonly (readonly [name: string, text: string])[] {
  if (setup.kind === "none") return [["Models", "None."]];
  if (setup.kind === "unreadable") {
    return [["Models", "The files of the setup are not valid, so nothing in them can be kept."]];
  }
  const { window_usd, week_usd } = setup.kind === "set" ? (setup.cloud ?? {}) : setup;
  const hasBudget = window_usd != null || week_usd != null;
  return [
    ...setup.tiers.map(
      (tier) =>
        [TIERS[tier.tier], `${tier.model}, ${where(tier)}. ${DATA[tier.to.data_class]}`] as const,
    ),
    ...(hasBudget
      ? [
          [
            "Budgets",
            `${asSet(window_usd ?? 0)} in 8 hours, ${asSet(week_usd ?? 0)} in a week`,
          ] as const,
        ]
      : []),
  ];
}

export const isSame = (a: Setup, b: Setup) => JSON.stringify(a) === JSON.stringify(b);

/** What the change does, from all that hostd says about it. */
export function effects(plan: Plan, inUse: Setup, { local, cloud: wanted }: Change): string[] {
  const { before, after, main_agent, free_models, deletes_key, checks } = plan;
  if (after.kind !== "set") return [];
  const { cloud, tiers } = after;
  const said: string[] = [];
  const answers = tiers.find(({ tier }) => tier === main_agent.after);
  if (!answers) said.push("No model can answer your questions with it.");
  else {
    const { to } = answers;
    const place = to.kind === "port" ? `port ${to.port} of this computer` : cloud?.provider;
    said.push(`What you type to the main agent, and what it may see, goes to ${place}.`);
  }
  if (local && after.local && local.port !== after.local.port) {
    said.push(
      `Your node uses port ${after.local.port} and not ${local.port}, because its variable HN_LLAMA_PORT says so.`,
    );
  }
  if (wanted?.key === "replace") {
    said.push(`The stored key of ${wanted.provider} is replaced by the one that you type below.`);
  }
  if (isSame(inUse, before) && main_agent.before && main_agent.before !== main_agent.after) {
    said.push(`Until now this model answered you: ${TIERS[main_agent.before]}.`);
  }
  for (const name of free_models) {
    said.push(`${name} has no price, so it is free here: no budget limits it.`);
  }
  if (cloud) {
    const isPriced = [cloud.small, cloud.large].some((it) => it.input_usd + it.output_usd > 0);
    if (isPriced && (cloud.window_usd === 0 || cloud.week_usd === 0)) {
      said.push("Paid calls stay off, because a budget is missing.");
    }
  } else said.push("No cloud provider is used.");
  if (deletes_key) said.push("The key for the provider or address before is deleted.");
  for (const { server, call } of checks) {
    const who = server === "local" ? "The model server on this computer" : cloud?.provider;
    said.push(
      call === "no_budget"
        ? `${who} stays unchecked, because no budget allows a call.`
        : `${who} is checked first, with one small ${call} call.`,
    );
  }
  return said;
}

const STAYS = "Nothing was changed, and the setup before stays in force.";

/** Why the one small call failed. What the server said could hold anything, so hostd gives only a code. */
function whyCheck(detail: string, { cloud }: Change, port: number | undefined): Say {
  const [, server, reason] = /^setup\.(local|cloud)_([a-z_]+)$/.exec(detail) ?? [];
  const say = (title: string, next: string): Say => [title, `${next} ${STAYS}`];
  if (reason === "no_model") {
    return say("Something answered, but not like a model", "Check the address or the port.");
  }
  if (server === "local") {
    const there = `port ${port}`;
    switch (reason) {
      case "unreachable":
        return say(`Nothing can be reached on ${there}`, "Start the model server, and try again.");
      case "not_found":
        return say(
          `The server on ${there} does not know the model`,
          "Check the name of the model and the port.",
        );
      case "timeout":
        return say(
          `The server on ${there} took too long to answer`,
          "It may still load the model. Try again in a minute.",
        );
      default:
        return say(`The server on ${there} answered with an error`, "Its own output can say why.");
    }
  }
  const provider = cloud?.provider ?? "The provider";
  switch (reason) {
    case "unauthorized":
      return say(
        `${provider} does not accept the key`,
        "Copy the key again, or make a new one there.",
      );
    case "forbidden":
      return say(
        `${provider} refuses the call`,
        "The key may not use this model, or the address is not on the public internet.",
      );
    case "unpaid":
      return say(
        `${provider} wants to be paid first, or your budget here is spent`,
        "Check your credit there, and the budget in Settings.",
      );
    case "refused":
      // Some answer this when the credit is used up, at a spend limit and for a key without a workspace.
      return say(
        `${provider} refuses the request`,
        "Check there that you have credit, that no spend limit is reached and that the key belongs to one workspace. Then check the name of the model.",
      );
    case "not_found":
      return say(
        `${provider} does not know the model, or the address is wrong`,
        "Check both with its documentation.",
      );
    case "limited":
      return say(
        `${provider} has a limit that is reached, or your credit there is used up`,
        "Wait a minute, or add credit there.",
      );
    case "unreachable":
      return say(`${provider} cannot be reached`, "Check the address and your network.");
    case "timeout":
      return say(`${provider} took too long to answer`, "Try again later.");
    default:
      return say(`${provider} has trouble`, "Try again later.");
  }
}

/** `port`: as it would be in force. A variable of hostd can set another one than the user typed. */
export function whyRefused({ code, detail }: Refusal, change?: Change, port?: number): Say {
  switch (code) {
    case "check_failed":
      return change && detail
        ? whyCheck(detail, change, port)
        : ["The new models could not be checked", STAYS];
    case "key_mismatch":
    case "changed":
      return [
        "The setup was changed meanwhile",
        "Your change was not made. The fields are as you left them. Look at them again, and go on.",
      ];
    case "busy":
      return ["Another change of the setup is under way", "Try again when it is done."];
    case "stopping":
      return ["Your node is stopping", `Try again when it runs. ${STAYS}`];
    case "invalid_setup":
      return [
        "These answers make no valid setup",
        `A job that you wrote in model-routing.json could be in the way. ${STAYS}`,
      ];
    default:
      return [
        "The setup cannot be read or written",
        "The log of your node can say more. This window shows what is in force once it can be read.",
      ];
  }
}

const isState = (code: unknown): code is keyof typeof TROUBLE =>
  typeof code === "string" && Object.hasOwn(TROUBLE, code);
export const troubleOf = (code: unknown): Say | undefined =>
  isState(code) ? TROUBLE[code] : undefined;

/** Why a change, or the question what it would do, did not reach hostd or was not done. Here the user tries again. */
export function whyNotSent(code: unknown): Say {
  if (code === "busy") return whyRefused({ status: "refused", code });
  const trouble = troubleOf(code);
  if (!trouble) return SAID.notDone;
  const next = trouble[1].replace(/ ?(This page goes on|The app tries again) by itself\./, "");
  return [trouble[0], `${next} Nothing was changed. Then try again here.`.trim()];
}

export const SAID = {
  notDone: ["Your node could not do that", "Nothing was changed. Try again."],
  unsure: [
    "Your node did not say whether it made the change",
    "Below is what is in force now. If a check is still under way, it can change in some minutes.",
  ],
  notRead: ["The setup could not be read", "This window tries again by itself."],
  noKey: [
    "That is no key",
    "It is empty, too long, or has a space or another sign that no key has. Nothing was sent.",
  ],
  noModel: ["Choose at least one of the two", "Without a model no agent can work."],
  toFix: ["Something above is missing or wrong", "Each field says what it needs."],
} as const satisfies Record<string, Say>;
