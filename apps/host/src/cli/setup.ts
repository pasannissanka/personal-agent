/**
 * `hn setup`: asks which models to use, writes the routing, the providers and the settings, and stores the provider's key (ADR-0047).
 * It opens the vault itself, so hostd must be stopped. That also keeps the key out of the local contract (C-21).
 */
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Redacted, redact } from "@hn/log";
import type { ModelRouting } from "@hn/spec-schema";
import { validate } from "@hn/validate";
import shipped from "../../config/model-routing.default.json";
import { type Dial, Egress, loadProviders, type Remote } from "../egress/index";
import type { Store } from "../store/index";
import { Vault } from "../vault/index";
import { CliError, codeOf, type LogOptions, openLog } from "./node";
import type { Prompt } from "./prompt";
import { type Settings, settingsFile } from "./settings";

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

const DEFAULTS = shipped as ModelRouting;
const CHECK_MS = 120_000;
const MAX_ANSWER = 1_000_000;
/** Stands for a model that is not set up. No provider has this name, and the local tier has no server then. */
const NONE = "none";

interface Local {
  model: string;
  port: number;
}
interface Model {
  name: string;
  input: number;
  output: number;
}
interface Cloud {
  provider: string;
  url: string;
  small: Model;
  large: Model;
  window: number;
  week: number;
  /** Undefined to keep the one that is stored. */
  key: Redacted<string> | undefined;
}
interface Choice {
  local?: Local;
  cloud?: Cloud;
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
    input: await ask(`${model}: USD for a million input tokens:`, usd),
    output: await ask(`${model}: USD for a million output tokens:`, usd),
  });
  return { ask, name, optional, usd, askPort, askPrices };
}

/** Writes beside `file` and hands the draft to `use`, which may rename it. */
function withDraft<T>(file: string, content: unknown, use: (draft: string) => T): T {
  const draft = `${file}.${randomBytes(8).toString("hex")}`;
  try {
    writeFileSync(draft, `${JSON.stringify(content, null, 2)}\n`, {
      flag: "wx",
      mode: 0o600,
      flush: true,
    });
    return use(draft);
  } finally {
    rmSync(draft, { force: true });
  }
}

/** The key's name holds the address it was given for, so a half-finished setup sends no key elsewhere (C-21). */
function entryOf(provider: string, url: string) {
  const address = createHash("sha256").update(url).digest("hex").slice(0, 16);
  return { url, secretRef: `provider/${provider}-${address}` };
}

/** As the gateway reads them. Undefined when it would refuse the file. */
function readProviders(file: string): Map<string, Remote> | undefined {
  try {
    return loadProviders(file);
  } catch {
    return undefined;
  }
}

/** False for a damaged one too: the new key then takes its place. */
function hasKey(vault: Vault, ref: string): boolean {
  try {
    return vault.get(ref) !== undefined;
  } catch {
    return false;
  }
}

async function askLocal(options: SetupOptions): Promise<Choice> {
  const { ask, name, askPort } = questions(options);
  const model = await ask("Name of the model, as the server knows it:", name);
  return { local: { model, port: await askPort() } };
}

async function askCloud(options: SetupOptions, files: Files, vault: Vault): Promise<Choice> {
  const { ask, name, optional, usd, askPort, askPrices } = questions(options);
  const provider = await ask("A short name for the provider, such as example-cloud:", (text) =>
    /^[a-z0-9_-]{1,64}$/.test(text) && !/todo/.test(text) && text !== NONE
      ? { value: text }
      : "Use up to 64 of a-z, 0-9, - and _.",
  );
  const url = await ask("Its address, such as https://api.example.com/v1:", (text) => {
    const draft = { [provider]: entryOf(provider, text) };
    return withDraft(files.providers, draft, readProviders)
      ? { value: text }
      : "Give an address that begins with https://, has a host name, and has no user, ? or #.";
  });
  const small = await askPrices(await ask("Name of the model for everyday questions:", name));
  const largeName = await ask(
    "Name of a stronger model for hard work (empty: the same):",
    optional(name, small.name),
  );
  const large = largeName === small.name ? small : await askPrices(largeName);
  const window = await ask(
    "USD that may be spent in 8 hours (empty: no paid calls):",
    optional(usd, 0),
  );
  const week = await ask(
    "USD that may be spent in a week (empty: no paid calls):",
    optional(usd, 0),
  );
  const localName = await ask(
    "Name of a model on a server on this machine, for private text (empty: none):",
    optional(name, undefined),
  );
  const local = localName === undefined ? undefined : { model: localName, port: await askPort() };

  const canKeep = hasKey(vault, entryOf(provider, url).secretRef);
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
  const cloud = { provider, url, small, large, window, week, key };
  return { cloud, ...(local && { local }) };
}

/** The shipped jobs, on the tiers that are set up. */
function routingOf({ local, cloud }: Choice): ModelRouting {
  const { tiers, jobs, fallbackOrder, fallbackRules } = DEFAULTS;
  // No model for pictures or for search is asked for. Nothing uses those jobs yet.
  const kept = Object.entries(jobs).filter(([, job]) => (job.model ?? "text") === "text");
  const onThisNode = kept.map(([name, { offlineTier: _, ...job }]) => {
    const tier = job.tier === "inherit" ? job.tier : ("local" as const);
    return [name, { ...job, tier, fallback: ["queue" as const] }] as const;
  });
  const tierOf = (tier: "small" | "large", model: Model | undefined) => ({
    provider: cloud?.provider ?? NONE,
    models: { text: `cloud:${model?.name ?? NONE}` },
    maxDataClass: tiers[tier].maxDataClass,
    // Not free, so that no budget would let a call through.
    pricePerMtokUsd: { input: model?.input ?? 1, output: model?.output ?? 1 },
  });
  return {
    version: "1.0.0",
    status: "active",
    maxBudget: cloud?.window ?? 0,
    maxWeeklyBudget: cloud?.week ?? 0,
    tiers: {
      local: {
        provider: "local",
        models: { text: `local:${local?.model ?? NONE}` },
        maxDataClass: tiers.local.maxDataClass,
        pricePerMtokUsd: { input: 0, output: 0 },
      },
      small: tierOf("small", cloud?.small),
      large: tierOf("large", cloud?.large),
    },
    jobs: Object.fromEntries(cloud ? kept : onThisNode),
    fallbackOrder,
    fallbackRules,
  };
}

interface Files {
  routing: string;
  providers: string;
}

/** The text of a file, or undefined when there is none. */
const textOf = (file: string) => (existsSync(file) ? readFileSync(file, "utf8") : undefined);

/** Asks before it replaces a file. False when the user does not want that. */
async function mayWrite(file: string, content: unknown, options: SetupOptions): Promise<boolean> {
  const old = textOf(file);
  if (old === undefined || old === `${JSON.stringify(content, null, 2)}\n`) return true;
  return /^y(es)?$/i.test(await answerTo(options, `${file} exists. Replace it? [y/N]`));
}

/** Why the one small call failed, by its status. What the server said could hold anything, so it is not shown. */
function whyFailed(status: number, { local, cloud }: Choice): string {
  if (!cloud) {
    const where = `port ${local?.port}`;
    if (status === 502) return `Nothing can be reached on ${where}. Is the model server running?`;
    if (status === 404)
      return `The server on ${where} does not know the model, or is no model server.`;
    return `The server on ${where} answered with an error (${status}). Its own output can say why.`;
  }
  const { provider } = cloud;
  if (status === 401) return `${provider} does not accept the key.`;
  if (status === 403) {
    return `${provider} refuses the call: the key may not use this model, or the address is not on the public internet.`;
  }
  if (status === 402) return `${provider} wants to be paid first, or the budget is spent.`;
  // Anthropic, for one, answers 400 when the credit is used up, at a spend limit and for a key without a workspace.
  if (status === 400) {
    return `${provider} refuses the request (400). Check there that you have credit, that no spend limit is reached and that the key belongs to one workspace. Then check the model name.`;
  }
  if (status === 404) return `${provider} does not know the model, or the address is wrong.`;
  if (status === 429)
    return `${provider} has a limit that is reached, or your credit there is used up.`;
  if (status === 502) return `${provider} cannot be reached. Check the address and your network.`;
  return `The provider ${provider} has trouble (${status}). Try again later.`;
}

/** An answer of a model, and not, for example, the page of another web server. */
async function isChat(response: Response): Promise<boolean> {
  try {
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body ?? []) {
      size += chunk.byteLength;
      if (size > MAX_ANSWER) return false;
      chunks.push(chunk);
    }
    const answer: unknown = JSON.parse(Buffer.concat(chunks).toString());
    const choices = (answer as { choices?: unknown } | null)?.choices;
    return Array.isArray(choices) && choices.length > 0;
  } catch {
    return false;
  }
}

/** One small call to the main agent's model, through the gateway: logged, and within the budgets. */
async function check(
  options: SetupOptions,
  choice: Choice,
  files: Files,
  on: { store: Store; vault: Vault },
): Promise<string | undefined> {
  const { stop, dialRemote } = options;
  const egress = new Egress({
    store: on.store,
    routingFile: files.routing,
    providers: loadProviders(files.providers),
    mcpServers: new Map(),
    ...(choice.local && { llamaServerPort: choice.local.port }),
    secret: (ref) => on.vault.get(ref),
    now: Date.now,
    ...(dialRemote && { dialRemote }),
    onFault: (error) =>
      options.log.error("host.fault", { error_code: codeOf(error) ?? "host.internal" }),
  });
  const tier = choice.cloud ? "small" : "local";
  const request = new Request("http://hostd/llm/v1/chat/completions", {
    method: "POST",
    headers: { "x-hn-run": "setup", "x-hn-job": "main_agent", "x-hn-tier": tier },
    body: JSON.stringify({ messages: [{ role: "user", content: "Say OK." }] }),
    signal: AbortSignal.any([stop, AbortSignal.timeout(CHECK_MS)]),
  });
  const run = { id: "setup", tier, mark: "shareable", begin: () => () => {} } as const;
  const response = await egress.llm(request, { run: () => run });
  if (!response.ok) {
    await response.body?.cancel();
    if (stop.aborted) return "You stopped the check.";
    return whyFailed(response.status, choice);
  }
  if (await isChat(response)) return undefined;
  if (stop.aborted) return "You stopped the check.";
  return "Something answered, but not like a model. Check the address or the port.";
}

export async function setup(options: SetupOptions): Promise<number> {
  const { dataDir, prompt, out, err } = options;
  const base = await openLog(options).catch((error) => {
    if (error instanceof CliError && error.code === "cli.node_in_use") {
      err("hostd runs on this data directory. Stop it, then run `hn setup` again.");
    }
    throw error;
  });
  const files: Files = {
    routing: join(dataDir, "model-routing.json"),
    providers: join(dataDir, "model-providers.json"),
  };
  try {
    const vault = await Vault.open(base.store, base.keys);
    const known = readProviders(files.providers);
    const { ask } = questions(options);
    const kind = await ask(
      "Which models: a server on this machine (local) or a provider (cloud)?",
      (text) => (text === "local" || text === "cloud" ? { value: text } : "Answer local or cloud."),
    );
    if (kind === "cloud" && !known) {
      err(`${files.providers} is not valid, so nothing in it can be kept.`);
    }
    const providers = known ?? new Map<string, Remote>();
    const choice =
      kind === "local" ? await askLocal(options) : await askCloud(options, files, vault);
    const { local, cloud } = choice;

    const routing = routingOf(choice);
    if (!validate("model-routing", routing).ok) {
      throw new CliError("cli.bad_setting", "these answers make no valid model-routing.json");
    }
    const writes: [string, unknown][] = [[files.routing, routing]];
    const entry = cloud && entryOf(cloud.provider, cloud.url);
    if (cloud) {
      writes.unshift([
        files.providers,
        { ...Object.fromEntries(providers), [cloud.provider]: entry },
      ]);
    }
    for (const [file, content] of writes) {
      if (!(await mayWrite(file, content, options))) throw new Ended();
    }

    // Without a question: the file holds only what the user has just chosen.
    const settings: Settings = {
      ...(local && { llamaServerPort: local.port }),
      ...(base.keys.source !== "credential" && { nodeKeyPlace: base.keys.source }),
    };
    writes.unshift([settingsFile(dataDir), settings]);

    try {
      // The routing last: it puts the others in use.
      if (cloud?.key && entry) {
        vault.set(entry.secretRef, cloud.key);
        out(`The key of ${cloud.provider} is in the vault of this node.`);
      }
      for (const [file, content] of writes) {
        withDraft(file, content, (draft) => renameSync(draft, file));
        out(`Wrote ${file}`);
      }
      // The key for the address before has no use now. One that the user named by hand stays.
      const old = cloud && providers.get(cloud.provider);
      if (cloud && old && old.secretRef === entryOf(cloud.provider, old.url).secretRef) {
        providers.set(cloud.provider, entryOf(cloud.provider, cloud.url));
        const isUsed = [...providers.values()].some((p) => p.secretRef === old.secretRef);
        if (!isUsed) vault.delete(old.secretRef);
      }
    } catch (error) {
      err("Not everything could be written. Only what is listed above was. Run `hn setup` again.");
      throw error;
    }
    const free = new Set(
      [cloud?.small, cloud?.large].flatMap((m) => (m && m.input + m.output === 0 ? [m.name] : [])),
    );
    if (cloud) {
      out(`What you type to the main agent, and what it may see, goes to ${cloud.provider}.`);
      for (const name of free)
        out(`${name} has no price, so it is free here: no budget limits it.`);
    }
    if (local && !cloud) out("No cloud provider is used.");
    if (local && options.hasPortVariable && local.port !== options.defaultPort) {
      out(
        `HN_LLAMA_PORT is set to ${options.defaultPort} and wins. Unset it to use ${local.port}.`,
      );
    }

    const hasNoBudget = cloud !== undefined && (cloud.window === 0 || cloud.week === 0);
    const off = "Calls to a model with a price are off, because a budget is missing.";
    if (hasNoBudget && !free.has(cloud.small.name)) {
      out(`${off} The provider was not checked.`);
    } else {
      if (hasNoBudget && !free.has(cloud.large.name)) out(off);
      // From here on Ctrl+C is a signal again.
      prompt.close();
      out("Checking with one small call…");
      const failure = await check(options, choice, files, { store: base.store, vault });
      if (failure !== undefined) {
        err(failure);
        err("The files stay as they are. Run `hn setup` again to change them.");
        return 1;
      }
      out("The model answered.");
    }
    out("Start hostd with: hn");
    return 0;
  } catch (error) {
    if (!(error instanceof Ended)) throw error;
    err("Setup ended, and nothing was changed.");
    return 1;
  } finally {
    prompt.close();
    base.close();
  }
}
