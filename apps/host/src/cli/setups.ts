/**
 * The setup of the models in force, and the only way to change it (ADR-0055). hostd uses it while it runs, and `hn setup`
 * when hostd does not. Nothing of a change goes to a log: no key, address, name of a model or amount (C-21, C-26).
 */
import { createHash, randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Redacted } from "@hn/log";
import type { ModelRouting } from "@hn/spec-schema";
import { type Egress, isKeyFor, isSetupKey, keyRefFor, type Remote } from "../egress/index";
import { canonicalJson } from "../store/index";
import type { LocalResult } from "../transport/index";
import type { Vault } from "../vault/index";
import {
  isUsable,
  loadModels,
  type Models,
  mainTier,
  modelsFor,
  providersInUse,
  routingFor,
  type SetupChange,
  type SetupPreview,
  type SetupView,
  setupNow,
  tiersOf,
} from "./models";
import type { Settings } from "./settings";
import { type NewFiles, SetupFiles, type SetupStep } from "./setup-files";

type Refused = Extract<LocalResult, { status: "refused" }>;
type Applied = Extract<LocalResult, { status: "setup_applied" }>;
type Check = SetupPreview["checks"][number] & { tier: "local" | "small" | "large" };

const CHECK_JOB = "setup_check";
const CHECK_MS = 120_000;
const MAX_ANSWER = 1_000_000;

export interface SetupsOptions {
  dataDir: string;
  vault: Vault;
  /** Makes the first gateway. */
  gateway: (models: Models) => Egress;
  /** The port that a variable sets. It wins over the one of the setup. */
  fixedPort?: number | undefined;
  /** For a data directory without a port in its settings. */
  defaultPort?: number | undefined;
  /** Read again after a change was finished. */
  settings: () => Settings;
  nodeKeyPlace: Settings["nodeKeyPlace"] | undefined;
  /** Checks each server, also one that is in use already. For `hn setup`, which knows of none in use. */
  isAllNew?: boolean;
  onFault: (error: unknown) => void;
  /** Called with the gateway of the new setup, right after it counts. */
  onChange?: (egress: Egress) => void;
  /** Whether a run could still need the key before. If so, call `release` once it has ended. */
  hasRun?: () => boolean;
  /** For tests. */
  onStep?: (step: SetupStep) => void;
}

interface Plan {
  said: SetupPreview;
  /** What was in force. */
  inForce: Models;
  /** What the files were. */
  texts: string;
  models: Models;
  files: NewFiles;
  keyRef: string | undefined;
  drop: string[];
  checks: Check[];
}

const refused = (code: Refused["code"], detail?: string): Refused => ({
  status: "refused",
  code,
  ...(detail !== undefined && { detail }),
});

/** By the status that the gateway gives. What the server said could hold anything (C-21). */
const FAILURES: Readonly<Record<number, string>> = {
  400: "refused",
  401: "unauthorized",
  402: "unpaid",
  403: "forbidden",
  404: "not_found",
  429: "limited",
  502: "unreachable",
};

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

export class Setups {
  readonly #options: SetupsOptions;
  readonly #files: SetupFiles;
  readonly #closing = new AbortController();
  #models: Models;
  #egress: Egress;
  #changedAt: number | undefined;
  /** The change that is under way. */
  #applying: Promise<unknown> | undefined;

  /** Finishes a change that a crash or a power cut broke off, before anything reads the files. */
  constructor(options: SetupsOptions) {
    this.#options = options;
    this.#files = new SetupFiles(options);
    this.#files.finish();
    this.release();
    this.#models = this.#load(options.onFault);
    this.#egress = options.gateway(this.#models);
    this.#changedAt = this.#files.changedAt();
  }

  /** The gateway with the setup in force. One that a run began with goes on as it was. */
  get egress(): Egress {
    return this.#egress;
  }

  /** Epoch milliseconds. Undefined without a setup. */
  get changedAt(): number | undefined {
    return this.#models.kind === "none" ? undefined : this.#changedAt;
  }

  read(): SetupView {
    const remotes = [...providersInUse(this.#models).values()];
    const at = this.changedAt;
    return {
      status: "setup",
      setup: setupNow(this.#models),
      key_stored: remotes.length > 0 && remotes.every((remote) => this.#hasKey(remote)),
      changed_at: at === undefined ? null : new Date(at).toISOString(),
    };
  }

  /** Changes nothing, but first finishes a change that was decided before. */
  preview(change: SetupChange): SetupPreview | Refused {
    const plan = this.#plan(change);
    return "said" in plan ? plan.said : plan;
  }

  /** Until the check has passed, the key is only in memory. */
  async apply(
    change: SetupChange,
    agreed: string,
    key: Redacted<string> | undefined,
  ): Promise<Applied | Refused> {
    if (this.#closing.signal.aborted) return refused("stopping");
    if (this.#applying) return refused("busy");
    const applying = this.#apply(change, agreed, key);
    this.#applying = applying;
    try {
      return await applying;
    } finally {
      this.#applying = undefined;
    }
  }

  /** Deletes the keys that a change left for the runs that began before it. */
  release(): void {
    try {
      this.#files.dropKeys();
    } catch (error) {
      // They stay named in the file, for the next time.
      this.#options.onFault(error);
    }
  }

  /** Breaks off a check. Nothing changes after it has resolved. */
  async close(): Promise<void> {
    this.#closing.abort();
    await this.#applying?.catch(() => {});
  }

  async #apply(
    change: SetupChange,
    agreed: string,
    key: Redacted<string> | undefined,
  ): Promise<Applied | Refused> {
    const plan = this.#plan(change);
    if (!("said" in plan)) return plan;
    if (plan.said.change_hash !== agreed) return refused("changed");
    if (plan.keyRef && !key) return refused("key_mismatch", "setup.key_missing");
    if (!plan.keyRef && key) return refused("key_mismatch", "setup.key_unexpected");

    const { vault, onFault, onChange, hasRun } = this.#options;
    const secret = (ref: string) => (ref === plan.keyRef ? key : vault.get(ref));
    // The free one first: when it fails, nothing is spent.
    for (const check of plan.checks) {
      if (check.call === "no_budget") continue;
      const failure = await this.#check(plan.models, secret, check);
      if (this.#closing.signal.aborted) return refused("stopping");
      if (failure) return refused("check_failed", `setup.${check.server}_${failure}`);
    }
    // The checks took their time.
    if (this.#models !== plan.inForce || this.#texts() !== plan.texts) return refused("changed");

    this.#files.decide(
      plan.files,
      plan.keyRef && key ? { ref: plan.keyRef, secret: key } : undefined,
      plan.drop,
    );
    // From here on it counts, so nothing may throw.
    this.#models = plan.models;
    this.#egress = this.#egress.with(plan.models);
    onChange?.(this.#egress);
    try {
      this.#files.finish();
      this.#changedAt = this.#files.changedAt();
    } catch (error) {
      // The next change or the next start finishes it.
      this.#changedAt = Date.now();
      onFault(error);
    }
    if (!hasRun?.()) this.release();
    const unchecked = plan.checks.flatMap((it) => (it.call === "no_budget" ? [it.server] : []));
    return { status: "setup_applied", unchecked };
  }

  #plan(change: SetupChange): Plan | Refused {
    if (!isUsable(change)) return refused("invalid_setup");
    this.#files.finish();
    const { fixedPort, nodeKeyPlace } = this.#options;
    const { local, cloud } = change;
    const inForce = this.#models;
    const texts = this.#texts();
    // What the files say, also when the user changed them since the start: that is what the change replaces.
    const disk = this.#load(() => {});

    const old = cloud && disk.providers.get(cloud.provider);
    // Only a name that a setup gave says which address a key is for. Any other stays where it is in use (C-21).
    const isSafe =
      old &&
      (isSetupKey(cloud.provider, old) ||
        isDeepStrictEqual(old, inForce.providers.get(cloud.provider)));
    const stored = old && old.url === cloud.url && isSafe && this.#hasKey(old) ? old : undefined;
    if (cloud && cloud.key !== "set" && !stored) return refused("key_mismatch", "setup.no_key");
    if (cloud?.key === "set" && stored) return refused("key_mismatch", "setup.key_exists");
    // Each key gets a name of its own, so that a run under way keeps the one that it began with.
    const keyRef =
      cloud && cloud.key !== "keep"
        ? keyRefFor(cloud.provider, cloud.url, randomBytes(4).toString("hex"))
        : undefined;

    const providers = new Map(disk.providers);
    for (const [name, remote] of providersInUse(disk)) {
      if (isSetupKey(name, remote)) providers.delete(name);
    }
    if (cloud) {
      const secretRef = keyRef ?? stored?.secretRef;
      providers.set(cloud.provider, { url: cloud.url, ...(secretRef && { secretRef }) });
    }
    const refs = new Set([...providers.values()].map(({ secretRef }) => secretRef));
    // Nobody could say to the user what is lost with files that cannot be read.
    const known = disk.kind === "unreadable" ? [] : [...disk.providers, ...inForce.providers];
    const dropped = known.filter(
      ([name, remote]) => isSetupKey(name, remote) && !refs.has(remote.secretRef),
    );

    // Damaged or missing files make no class looser (C-04).
    const routing = routingFor(change, disk.routing ?? inForce.routing);
    const models = modelsFor(routing, providers, fixedPort ?? local?.port);
    const after = setupNow(models);
    // Such as a job of the user that no longer fits.
    if (after.kind !== "set") return refused("invalid_setup");
    const checks = this.#checksOf(change, inForce, models);
    const free = [cloud?.small, cloud?.large].flatMap((model) =>
      model && model.input_usd + model.output_usd === 0 ? [model.name] : [],
    );
    const said = {
      status: "setup_change" as const,
      before: setupNow(disk),
      after,
      main_agent: { before: mainTier(disk), after: mainTier(models) },
      // Not a replaced one: there is still a key for that address.
      deletes_key: dropped.some(
        ([, remote]) => remote.secretRef !== stored?.secretRef && this.#hasKey(remote),
      ),
      free_models: [...new Set(free)],
      checks: checks.map(({ server, call }) => ({ server, call })),
    };
    const hash = createHash("sha256").update(canonicalJson({ change, said, texts }));
    return {
      said: { ...said, change_hash: `sha256:${hash.digest("hex")}` },
      inForce,
      texts,
      models,
      files: {
        settings: {
          ...(local && { llamaServerPort: local.port }),
          ...(nodeKeyPlace && { nodeKeyPlace }),
        },
        ...((cloud || JSON.parse(texts)[1] !== null) && {
          providers: Object.fromEntries(providers),
        }),
        routing,
      },
      keyRef,
      drop: [...new Set(dropped.flatMap(([, { secretRef }]) => secretRef ?? []))],
      checks,
    };
  }

  /** The servers whose address, port, model or key is new, and the model to ask there. */
  #checksOf({ local, cloud }: SetupChange, before: Models, after: Models): Check[] {
    const isAllNew = this.#options.isAllNew === true;
    const [was, will] = [tiersOf(before), tiersOf(after)];
    const checks: Check[] = [];
    const port = will.find(({ tier }) => tier === "local");
    const isKnown = was.some(
      ({ model, to }) =>
        to.kind === "port" &&
        port?.to.kind === "port" &&
        to.port === port.to.port &&
        model === port.model,
    );
    if (local && (isAllNew || !isKnown)) {
      checks.push({ server: "local", call: "free", tier: "local" });
    }
    if (cloud) {
      const known = was.flatMap(({ tier, model, to }) =>
        to.kind === "address" &&
        to.url === cloud.url &&
        before.routing?.tiers[tier].provider === cloud.provider
          ? [model]
          : [],
      );
      const isSame = cloud.key === "keep" && !isAllNew;
      const tier = (["small", "large"] as const).find(
        (it) => !isSame || !known.includes(cloud[it].name),
      );
      if (tier) {
        const asked = cloud[tier];
        const isFree = asked.input_usd + asked.output_usd === 0;
        const call = isFree ? "free" : this.#hasBudget(after) ? "paid" : "no_budget";
        checks.push({ server: "cloud", call, tier });
      }
    }
    return checks;
  }

  /** With what is spent already (ADR-0047). */
  #hasBudget(models: Models): boolean {
    const { window, week } = this.#egress.with(models).budget();
    return [window, week].every(({ limit, spent }) => spent < (limit ?? 0));
  }

  /** One small call through the gateway: logged, and within the new budgets. Gives what is wrong. */
  async #check(
    models: Models,
    secret: Parameters<Egress["with"]>[1],
    { tier }: Check,
  ): Promise<string | undefined> {
    const { routing } = models;
    if (!routing) return "failed";
    // A job of its own, because the user can have written one that does not use this tier.
    const job: ModelRouting["jobs"][string] = {
      tier,
      maxDataClass: "shareable",
      fallback: ["queue"],
      source: "plan",
    };
    const jobs = { ...routing.jobs, [CHECK_JOB]: job };
    const trial = this.#egress.with({ ...models, routing: { ...routing, jobs } }, secret);
    const timeout = AbortSignal.timeout(CHECK_MS);
    const request = new Request("http://hostd/llm/v1/chat/completions", {
      method: "POST",
      headers: { "x-hn-run": "setup", "x-hn-job": CHECK_JOB, "x-hn-tier": tier },
      body: JSON.stringify({ messages: [{ role: "user", content: "Say OK." }] }),
      signal: AbortSignal.any([this.#closing.signal, timeout]),
    });
    const run = { id: "setup", tier, mark: "shareable", begin: () => () => {} } as const;
    const response = await trial.llm(request, { run: () => run });
    if (response.ok && (await isChat(response))) return undefined;
    if (!response.ok) await response.body?.cancel();
    if (timeout.aborted) return "timeout";
    return response.ok ? "no_model" : (FAILURES[response.status] ?? "failed");
  }

  #load(onFault: (error: unknown) => void): Models {
    const { dataDir, settings, fixedPort, defaultPort } = this.#options;
    let port = fixedPort;
    try {
      port ??= settings().llamaServerPort ?? defaultPort;
    } catch (error) {
      onFault(error);
    }
    return loadModels(dataDir, port, onFault);
  }

  #texts(): string {
    return JSON.stringify(this.#files.texts());
  }

  /** False for a damaged one too: a new key then takes its place. */
  #hasKey(remote: Remote): boolean {
    try {
      const { secretRef } = remote;
      return (
        secretRef !== undefined &&
        isKeyFor(remote) &&
        this.#options.vault.get(secretRef) !== undefined
      );
    } catch {
      return false;
    }
  }
}
