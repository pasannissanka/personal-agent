/**
 * `hn setup`: asks which models to use, shows what a change does, and has it made (ADR-0055). When hostd runs, it makes the
 * change and goes on. Else this opens the vault itself. The code that changes the setup is the same.
 */
import { isDeepStrictEqual } from "node:util";
import { type Redacted, redact } from "@hn/log";
import { type Dial, Egress, isProviderAddress } from "../egress/index";
import { connectLocal, type LocalCall, type LocalResult, TransportError } from "../transport/index";
import { Vault } from "../vault/index";
import { CliError, codeOf } from "./errors";
import { routingFile, type SetupChange, type SetupPreview, type SetupView } from "./models";
import { type LogOptions, openLog } from "./node";
import type { Prompt } from "./prompt";
import { readSettings } from "./settings";
import { Setups } from "./setups";

export interface SetupOptions extends LogOptions {
  /** The port to offer for a model server. */
  defaultPort: number;
  /** HN_LLAMA_PORT is set, which wins over the settings file. `defaultPort` is its value then. */
  hasPortVariable: boolean;
  prompt: Prompt;
  out: (line: string) => void;
  err: (line: string) => void;
  /** Aborted when the user stops `hn`. */
  stop: AbortSignal;
  /** For tests. */
  dialRemote?: Dial;
}

type Refused = Extract<LocalResult, { status: "refused" }>;
type Cloud = NonNullable<SetupChange["cloud"]>;
type Model = Cloud["small"];
type Tiers = Extract<SetupView["setup"], { kind: "set" }>["tiers"];

/** Who makes the change: the running hostd, or this process. */
interface Target {
  isRunning: boolean;
  read(): Promise<LocalResult>;
  preview(change: SetupChange): Promise<LocalResult>;
  apply(change: SetupChange, hash: string, key?: Redacted<string>): Promise<LocalResult>;
  close(): Promise<void>;
}

/** The input ended, or the user pressed Ctrl+C. */
class Ended extends Error {}

/** One line, or `Ended`. */
async function answerTo(
  { prompt, stop }: SetupOptions,
  question: string,
  isHidden = false,
): Promise<string> {
  if (stop.aborted) throw new Ended();
  const { promise: stopped, resolve } = Promise.withResolvers<undefined>();
  const onStop = () => resolve(undefined);
  stop.addEventListener("abort", onStop);
  try {
    const answer = await Promise.race([prompt.ask(question, isHidden), stopped]);
    if (answer === undefined) throw new Ended();
    return answer.trim();
  } finally {
    stop.removeEventListener("abort", onStop);
  }
}

/** Gives the value of an answer, or a string that says what is wrong with it. */
type Read<T> = (answer: string) => { value: T } | string;

function questions(options: SetupOptions) {
  const { prompt, err, defaultPort } = options;
  async function ask<T>(question: string, read: Read<T>, isHidden = false): Promise<T> {
    for (;;) {
      const result = read(await answerTo(options, question, isHidden));
      if (typeof result !== "string") return result.value;
      err(result);
      // From a pipe the next line is the answer to the next question.
      if (!prompt.isTerminal) throw new Ended();
    }
  }
  const name: Read<string> = (text) =>
    /^[\x21-\x7e]{1,120}$/.test(text) && !/todo/i.test(text)
      ? { value: text }
      : "A model name is up to 120 letters, digits and signs, without spaces.";
  const optional =
    <T, E>(read: Read<T>, empty: E): Read<T | E> =>
    (text) =>
      text === "" ? { value: empty } : read(text);
  const usd: Read<number> = (text) =>
    /^\d{1,9}(\.\d{1,9})?$/.test(text) ? { value: Number(text) } : "Give a number, such as 2.50.";
  const port: Read<number> = (text) =>
    /^\d{1,5}$/.test(text) && Number(text) > 0 && Number(text) < 65536
      ? { value: Number(text) }
      : "A port is a number from 1 to 65535.";
  const askPort = () =>
    ask(`Port of the model server on this machine [${defaultPort}]:`, optional(port, defaultPort));
  const askPrices = async (model: string): Promise<Model> => ({
    name: model,
    input_usd: await ask(`${model}: USD for a million input tokens:`, usd),
    output_usd: await ask(`${model}: USD for a million output tokens:`, usd),
  });
  return { ask, name, optional, usd, askPort, askPrices };
}

/** Undefined when no hostd runs. */
async function runningHost(dataDir: string): Promise<Target | undefined> {
  try {
    const { request, close } = await connectLocal({ dataDir });
    return {
      isRunning: true,
      read: () => request("setup.read", {}),
      preview: (change) => request("setup.preview", { change }),
      apply: (change, change_hash, key) => {
        const params: Extract<LocalCall, { method: "setup.apply" }>["params"] = {
          change,
          change_hash,
          // To hostd alone: it has shown the key of the data directory (ADR-0046).
          ...(key && { key: key.reveal() }),
        };
        return request("setup.apply", params);
      },
      close: async () => close(),
    };
  } catch (error) {
    if (error instanceof TransportError && error.code === "transport.not_running") return undefined;
    throw error;
  }
}

async function ownNode(options: SetupOptions): Promise<Target> {
  const { dataDir, log, dialRemote } = options;
  const base = await openLog(options);
  try {
    const vault = await Vault.open(base.store, base.keys);
    const onFault = (error: unknown) =>
      log.error("host.fault", { error_code: codeOf(error) ?? "host.internal" });
    const setups = new Setups({
      dataDir,
      vault,
      settings: () => readSettings(dataDir),
      nodeKeyPlace: base.keys.source === "credential" ? undefined : base.keys.source,
      isAllNew: true,
      gateway: (models) => {
        const gateway = {
          store: base.store,
          routingFile: routingFile(dataDir),
          providers: models.providers,
          mcpServers: new Map(),
          secret: (ref: string) => vault.get(ref),
          now: Date.now,
          ...(dialRemote && { dialRemote }),
          onFault,
        };
        return new Egress(gateway, models);
      },
      onFault,
    });
    return {
      isRunning: false,
      read: async () => setups.read(),
      preview: async (change) => setups.preview(change),
      apply: (change, hash, key) => setups.apply(change, hash, key),
      async close() {
        await setups.close();
        base.close();
      },
    };
  } catch (error) {
    base.close();
    throw error;
  }
}

async function askCloud(
  options: SetupOptions,
  now: SetupView,
): Promise<{ change: SetupChange; key: Redacted<string> | undefined }> {
  const { ask, name, optional, usd, askPort, askPrices } = questions(options);
  const provider = await ask("A short name for the provider, such as example-cloud:", (text) =>
    /^[a-z0-9_-]{1,64}$/.test(text) && !/todo/.test(text) && text !== "none"
      ? { value: text }
      : "Use up to 64 of a-z, 0-9, - and _.",
  );
  const url = await ask("Its address, such as https://api.example.com/v1:", (text) =>
    text.length <= 2048 && isProviderAddress(text)
      ? { value: text }
      : "Give an address that begins with https://, has a host name, and has no user, ? or #.",
  );
  const small = await askPrices(await ask("Name of the model for everyday questions:", name));
  const largeName = await ask(
    "Name of a stronger model for hard work (empty: the same):",
    optional(name, small.name),
  );
  const large = largeName === small.name ? small : await askPrices(largeName);
  const window_usd = await ask(
    "USD that may be spent in 8 hours (empty: no paid calls):",
    optional(usd, 0),
  );
  const week_usd = await ask(
    "USD that may be spent in a week (empty: no paid calls):",
    optional(usd, 0),
  );
  const localName = await ask(
    "Name of a model on a server on this machine, for private text (empty: none):",
    optional(name, undefined),
  );
  const local = localName === undefined ? null : { model: localName, port: await askPort() };

  const { setup, key_stored } = now;
  const old = setup.kind === "set" ? setup.cloud : null;
  const canKeep = key_stored && old?.provider === provider && old.url === url;
  const key = await ask(
    `The key of ${provider}, which is not shown${canKeep ? " (empty: keep the stored one)" : ""}:`,
    (text) => {
      if (text === "" && canKeep) return { value: undefined };
      return /^[\x21-\x7e]{1,4096}$/.test(text)
        ? { value: redact(text) }
        : "That is no key: it is empty, too long, or has a space or another sign that no key has.";
    },
    true,
  );
  const use = key === undefined ? "keep" : canKeep ? "replace" : "set";
  const cloud: Cloud = { provider, url, small, large, window_usd, week_usd, key: use };
  return { change: { local, cloud }, key };
}

const pricesOf = ({ input_usd, output_usd }: Tiers[number]) =>
  `${input_usd ?? "?"} and ${output_usd ?? "?"} USD for a million tokens in and out`;

const DATA = {
  local_only: "all data, also private",
  pseudonymizable: "what you type and other personal data",
  shareable: "only data that may be shared",
} as const;

/** The models, where they are, what may go there and what it may cost. */
function describe(setup: SetupView["setup"]): string[] {
  if (setup.kind === "none") return ["  no models"];
  if (setup.kind === "unreadable") {
    return ["  The files are not valid, so nothing in them can be kept."];
  }
  const { window_usd, week_usd } = setup.kind === "set" ? (setup.cloud ?? {}) : setup;
  const hasBudget = window_usd != null || week_usd != null;
  return [
    ...setup.tiers.flatMap((tier) => {
      const { to } = tier;
      const where =
        to.kind === "port" ? `port ${to.port} of this machine` : `${to.url}, ${pricesOf(tier)}`;
      return [`  ${tier.tier}: ${tier.model}, on ${where}`, `    may get ${DATA[to.data_class]}`];
    }),
    ...(hasBudget
      ? [`  budgets: ${window_usd ?? 0} USD in 8 hours, ${week_usd ?? 0} USD in a week`]
      : []),
  ];
}

/** All that hostd says about the change, before the user agrees. */
function show(plan: SetupPreview, inUse: SetupView["setup"], { out }: SetupOptions) {
  const { before, after, main_agent, free_models, deletes_key, checks } = plan;
  const isAsWritten = isDeepStrictEqual(inUse, before);
  if (inUse.kind !== "none") for (const line of ["Now:", ...describe(inUse)]) out(line);
  if (!isAsWritten) {
    out("The files were changed since hostd started. They say, but it is not in use:");
    for (const line of describe(before)) out(line);
  }
  for (const line of ["New:", ...describe(after)]) out(line);
  if (after.kind !== "set") return;
  const { cloud, tiers } = after;
  const answers = tiers.find(({ tier }) => tier === main_agent.after);
  if (!answers) out("No model can answer your questions with it.");
  else {
    const { to } = answers;
    const where = to.kind === "port" ? `port ${to.port} of this machine` : cloud?.provider;
    out(`What you type to the main agent, and what it may see, goes to ${where}.`);
  }
  if (isAsWritten && main_agent.before && main_agent.before !== main_agent.after) {
    out(`Until now the ${main_agent.before} model answered you.`);
  }
  for (const name of free_models) {
    out(`${name} has no price, so it is free here: no budget limits it.`);
  }
  if (cloud) {
    const isPriced = [cloud.small, cloud.large].some((it) => it.input_usd + it.output_usd > 0);
    if (isPriced && (cloud.window_usd === 0 || cloud.week_usd === 0)) {
      out("Calls to a model with a price are off, because a budget is missing.");
    }
  } else out("No cloud provider is used.");
  if (deletes_key) out("The key for the provider or address before is deleted.");
  for (const { server, call } of checks) {
    const who = server === "local" ? "The model server on this machine" : cloud?.provider;
    out(
      call === "no_budget"
        ? `${who} stays unchecked, because no budget allows a call.`
        : `${who} is checked first, with one small ${call} call.`,
    );
  }
}

/** Why the one small call failed. What the server said could hold anything, so only the code came here. */
function whyFailed(
  detail: string,
  { local, cloud }: SetupChange,
  port: number | undefined,
): string {
  const [, server, reason] = /^setup\.(local|cloud)_([a-z_]+)$/.exec(detail) ?? [];
  if (reason === "no_model") {
    return "Something answered, but not like a model. Check the address or the port.";
  }
  if (server === "local") {
    const where = `port ${port ?? local?.port}`;
    switch (reason) {
      case "unreachable":
        return `Nothing can be reached on ${where}. Is the model server running?`;
      case "not_found":
        return `The server on ${where} does not know the model, or is no model server.`;
      case "timeout":
        return `The server on ${where} took too long to answer.`;
      default:
        return `The server on ${where} answered with an error. Its own output can say why.`;
    }
  }
  const provider = cloud?.provider ?? "The provider";
  switch (reason) {
    case "unauthorized":
      return `${provider} does not accept the key.`;
    case "forbidden":
      return `${provider} refuses the call: the key may not use this model, or the address is not on the public internet.`;
    case "unpaid":
      return `${provider} wants to be paid first, or the budget is spent.`;
    case "refused":
      // Anthropic, for one, answers 400 when the credit is used up, at a spend limit and for a key without a workspace.
      return `${provider} refuses the request. Check there that you have credit, that no spend limit is reached and that the key belongs to one workspace. Then check the model name.`;
    case "not_found":
      return `${provider} does not know the model, or the address is wrong.`;
    case "limited":
      return `${provider} has a limit that is reached, or your credit there is used up.`;
    case "unreachable":
      return `${provider} cannot be reached. Check the address and your network.`;
    case "timeout":
      return `${provider} took too long to answer. Try again later.`;
    default:
      return `The provider ${provider} has trouble. Try again later.`;
  }
}

function whyRefused(
  { code, detail }: Refused,
  change: SetupChange | undefined,
  port?: number,
): string {
  switch (code) {
    case "check_failed":
      return change && detail
        ? whyFailed(detail, change, port)
        : "The new models could not be checked.";
    case "key_mismatch":
      if (detail === "setup.no_key") {
        return "No key is stored for this address any more. Run `hn setup` again and type the key.";
      }
      return "The setup was changed meanwhile. Run `hn setup` again.";
    case "changed":
      return "The setup was changed meanwhile. Run `hn setup` again.";
    case "busy":
      return "Another change of the setup is under way. Try again when it is done.";
    case "stopping":
      return "hostd is stopping.";
    case "invalid_setup":
      return "These answers make no valid setup. A job that you wrote in model-routing.json could be in the way.";
    default:
      return "The setup cannot be read or written. The output of hostd can say more.";
  }
}

/** Resolves when `stop` is aborted. The change then ends by itself, or hostd finishes it. */
const stopped = (stop: AbortSignal) =>
  new Promise<undefined>((resolve) => {
    if (stop.aborted) resolve(undefined);
    else stop.addEventListener("abort", () => resolve(undefined), { once: true });
  });

export async function setup(options: SetupOptions): Promise<number> {
  const { dataDir, prompt, out, err, stop } = options;
  let target: Target | undefined;
  try {
    target = (await runningHost(dataDir)) ?? (await ownNode(options));
    const now = await target.read();
    if (now.status !== "setup") {
      err(
        now.status === "refused" ? whyRefused(now, undefined) : "hostd gave an unexpected answer.",
      );
      return 1;
    }
    const known = now.setup.kind === "set" ? now.setup.local?.port : undefined;
    const isVariable = options.hasPortVariable && !target.isRunning;
    const asked = {
      ...options,
      defaultPort: isVariable ? options.defaultPort : (known ?? options.defaultPort),
    };
    const { ask, name, askPort } = questions(asked);
    const kind = await ask(
      "Which models: a server on this machine (local) or a provider (cloud)?",
      (text) => (text === "local" || text === "cloud" ? { value: text } : "Answer local or cloud."),
    );
    let change: SetupChange;
    let key: Redacted<string> | undefined;
    if (kind === "local") {
      const model = await ask("Name of the model, as the server knows it:", name);
      change = { local: { model, port: await askPort() }, cloud: null };
    } else ({ change, key } = await askCloud(asked, now));

    let plan = await target.preview(change);
    if (plan.status === "refused" && plan.code === "key_mismatch" && change.cloud && key) {
      // The files no longer say what `now` says. The key that was typed is right for both.
      const use = plan.detail === "setup.no_key" ? "set" : "replace";
      change = { ...change, cloud: { ...change.cloud, key: use } };
      plan = await target.preview(change);
    }
    if (plan.status !== "setup_change") {
      err(
        plan.status === "refused" ? whyRefused(plan, change) : "hostd gave an unexpected answer.",
      );
      return 1;
    }
    // The files can say something else than what hostd uses.
    const [inUse, onDisk] = [now.setup, plan.before];
    show(plan, inUse, options);
    const isFirst = inUse.kind === "none" && onDisk.kind === "none";
    const isSame = [inUse, onDisk].every((it) => isDeepStrictEqual(it, plan.after));
    const isNew = isFirst || isSame;
    if (!isNew) {
      const answer = await answerTo(options, "Replace the setup with the new one? [y/N]");
      if (!/^y(es)?$/i.test(answer)) throw new Ended();
    }
    // From here on Ctrl+C is a signal again.
    prompt.close();
    for (const { call } of plan.checks) {
      if (call !== "no_budget") out("Checking with one small call…");
    }
    const done = await Promise.race([target.apply(change, plan.change_hash, key), stopped(stop)]);
    if (!done) {
      err(
        target.isRunning
          ? "You stopped waiting. hostd goes on; `hn status` shows the models in use."
          : "You stopped the check, and nothing was changed.",
      );
      return 1;
    }
    if (done.status !== "setup_applied") {
      const local = plan.after.kind === "set" ? plan.after.local : null;
      err(
        done.status === "refused"
          ? whyRefused(done, change, local?.port)
          : "hostd gave an unexpected answer.",
      );
      // For any other reason hostd may already have it, for example when the disk is full.
      if (done.status === "refused" && done.code !== "unsupported") {
        err("Nothing was changed. Run `hn setup` again.");
      }
      return 1;
    }
    if (plan.checks.some(({ call }) => call !== "no_budget")) out("The model answered.");
    if (key) out(`The key of ${change.cloud?.provider} is in the vault of this node.`);
    out(`The setup is stored in ${dataDir}.`);
    if (target.isRunning) {
      out("hostd uses it from now on.");
      return 0;
    }
    if (isVariable && change.local && change.local.port !== options.defaultPort) {
      out(
        `HN_LLAMA_PORT is set to ${options.defaultPort} and wins. Unset it to use ${change.local.port}.`,
      );
    }
    out("Start hostd with: hn");
    return 0;
  } catch (error) {
    if (error instanceof Ended) {
      err("Setup ended, and nothing was changed.");
      return 1;
    }
    if (error instanceof CliError && error.code === "cli.node_in_use") {
      err(
        "hostd uses this data directory but does not answer. Stop it, then run `hn setup` again.",
      );
    }
    throw error;
  } finally {
    prompt.close();
    await target?.close();
  }
}
