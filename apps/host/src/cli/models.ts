/** The setup of the models: what the files say, what a change makes of it, and how a client is told (ADR-0055). */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { DataClass, ModelRouting } from "@hn/spec-schema";
import { validate } from "@hn/validate";
import shipped from "../../config/model-routing.default.json";
import {
  isKeyFor,
  isMorePrivate,
  isProviderAddress,
  loadProviders,
  type ModelSetup,
  type Remote,
  routeOf,
} from "../egress/index";
import { TYPED } from "../harness/questions/index";
import type { LocalCall, LocalResult } from "../transport/index";

type Result<S extends LocalResult["status"]> = Extract<LocalResult, { status: S }>;
export type SetupChange = Extract<LocalCall, { method: "setup.preview" }>["params"]["change"];
export type SetupView = Result<"setup">;
export type SetupPreview = Result<"setup_change">;
type SetupNow = SetupView["setup"];
type SetupSet = Extract<SetupNow, { kind: "set" }>;
type Cloud = NonNullable<SetupSet["cloud"]>;
type Tiers = ModelRouting["tiers"];
type Jobs = ModelRouting["jobs"];
type Tier = keyof Tiers;
type Classes = Record<Tier, DataClass>;

const DEFAULTS = shipped as ModelRouting;
/** Stands for a model that is not set up. No provider has this name, and the local tier has no server then. */
const NONE = "none";
const CLOUD_TIERS = ["small", "large"] as const;
const TIERS = ["local", ...CLOUD_TIERS] as const;
/** The contract has room for this much of an address. */
const MAX_URL = 2048;

/** One setup, as hostd has it in force or as the files have it. */
export interface Models extends ModelSetup {
  /** `none` without a routing file. */
  readonly kind: "none" | "readable" | "unreadable";
}

export const routingFile = (dataDir: string) => join(dataDir, "model-routing.json");
export const providersFile = (dataDir: string) => join(dataDir, "model-providers.json");

/** A local tier without a model has no server either. */
function withPort(models: Omit<Models, "llamaServerPort">, port: number | undefined): Models {
  const hasModel = models.routing?.tiers.local.models.text !== `local:${NONE}`;
  return port !== undefined && hasModel ? { ...models, llamaServerPort: port } : models;
}

/** Never throws: without a valid routing nothing is routed, and without valid providers the local tier still works. */
export function loadModels(
  dataDir: string,
  port: number | undefined,
  onFault: (error: unknown) => void,
): Models {
  let providers: ReadonlyMap<string, Remote> = new Map();
  let routing: ModelRouting | undefined;
  let kind: Models["kind"] = existsSync(routingFile(dataDir)) ? "unreadable" : "none";
  try {
    const { ok, value } = readRouting(readFileSync(routingFile(dataDir), "utf8"));
    if (ok) {
      routing = value;
      kind = "readable";
    }
  } catch {
    // Missing or not JSON. `kind` says which.
  }
  try {
    providers = loadProviders(providersFile(dataDir));
    if ([...providers.values()].some(({ url }) => url.length > MAX_URL)) kind = "unreadable";
  } catch (error) {
    kind = "unreadable";
    onFault(error);
  }
  return withPort({ kind, routing, providers }, port);
}

function readRouting(text: string): { ok: boolean; value?: ModelRouting } {
  const { ok, value } = validate("model-routing", JSON.parse(text)) as {
    ok: boolean;
    value?: ModelRouting;
  };
  return ok && value ? { ok, value } : { ok: false };
}

const stricter = (a: DataClass, b: DataClass): DataClass => (isMorePrivate(a, b) ? b : a);

/** No tier may see more than in the shipped routing, or than the user has written (C-04). */
function classesOf(old: ModelRouting | undefined): Classes {
  const of = (tier: Tier) =>
    stricter(DEFAULTS.tiers[tier].maxDataClass, old?.tiers[tier].maxDataClass ?? "local_only");
  return { local: of("local"), small: of("small"), large: of("large") };
}

/** The shipped jobs on the tiers that are set up. No model for pictures or for search is asked for. */
function shippedJobs(hasCloud: boolean, classes: Classes): Jobs {
  const kept = Object.entries(DEFAULTS.jobs).filter(([, job]) => (job.model ?? "text") === "text");
  return Object.fromEntries(
    kept.map(([name, job]) => {
      if (job.tier === "inherit") return [name, job];
      const { offlineTier, ...rest } = job;
      const placed = hasCloud
        ? job
        : { ...rest, tier: "local" as const, fallback: ["queue" as const] };
      const used = hasCloud ? [job.tier, offlineTier, ...job.fallback] : ["local" as const];
      const maxDataClass = used
        .flatMap((tier) => (tier === undefined || tier === "queue" ? [] : [classes[tier]]))
        .reduce(stricter, job.maxDataClass ?? "local_only");
      return [name, { ...placed, maxDataClass }];
    }),
  );
}

/** The jobs that the user has written: those that a setup with these tiers does not make. Also one that it makes with others. One for a model that is not asked for cannot stay. */
function jobsByHand(old: ModelRouting | undefined): Jobs {
  if (!old) return {};
  const bare = ({ note: _, source: __, ...job }: Jobs[string]) => job;
  const made = shippedJobs(old.tiers.small.provider !== NONE, classesOf(old));
  return Object.fromEntries(
    Object.entries(old.jobs).filter(([name, job]) => {
      const same = Object.hasOwn(made, name) ? made[name] : undefined;
      const isMade = same !== undefined && isDeepStrictEqual(bare(same), bare(job));
      return (job.model ?? "text") === "text" && !isMade;
    }),
  );
}

type Wanted = Pick<SetupSet, "local"> & {
  cloud: Omit<Cloud, "url" | "window_usd" | "week_usd"> | null;
};

function tiersFor({ local, cloud }: Wanted, classes: Classes): Tiers {
  const remote = (tier: (typeof CLOUD_TIERS)[number]) => ({
    provider: cloud?.provider ?? NONE,
    models: { text: `cloud:${cloud?.[tier].name ?? NONE}` },
    maxDataClass: classes[tier] as Exclude<DataClass, "local_only">,
    // Not free, so that no budget would let a call through.
    pricePerMtokUsd: { input: cloud?.[tier].input_usd ?? 1, output: cloud?.[tier].output_usd ?? 1 },
  });
  return {
    local: {
      provider: "local",
      models: { text: `local:${local?.model ?? NONE}` },
      maxDataClass: classes.local,
      pricePerMtokUsd: { input: 0, output: 0 },
    },
    small: remote("small"),
    large: remote("large"),
  };
}

/** The routing of a change. It keeps a stricter class of a tier and the jobs that the user wrote (ADR-0055). */
export function routingFor(change: SetupChange, old: ModelRouting | undefined): ModelRouting {
  const classes = classesOf(old);
  const { cloud } = change;
  return {
    version: "1.0.0",
    status: "active",
    maxBudget: cloud?.window_usd ?? 0,
    maxWeeklyBudget: cloud?.week_usd ?? 0,
    tiers: tiersFor(change, classes),
    jobs: { ...shippedJobs(cloud !== null, classes), ...jobsByHand(old) },
    fallbackOrder: DEFAULTS.fallbackOrder,
    fallbackRules: DEFAULTS.fallbackRules,
  };
}

export function modelsFor(
  routing: ModelRouting,
  providers: ReadonlyMap<string, Remote>,
  port: number | undefined,
): Models {
  return withPort({ kind: "readable", routing, providers }, port);
}

/** Beyond what the contract says of a change: names that stand for nothing, and an address that is not as written. */
export const isUsable = ({ local, cloud }: SetupChange): boolean =>
  (local !== null || cloud !== null) &&
  [local?.model, cloud?.provider, cloud?.small.name, cloud?.large.name].every(
    (name) => name === undefined || (name !== NONE && !/todo/i.test(name)),
  ) &&
  (cloud === null || isProviderAddress(cloud.url));

const nameOf = (model: string) => model.slice(model.indexOf(":") + 1);

/** The tiers that something answers for, and where their data goes. */
export function tiersOf({ routing, providers, llamaServerPort: port }: Models): SetupSet["tiers"] {
  if (!routing) return [];
  return TIERS.flatMap((tier): SetupSet["tiers"] => {
    const { provider, models, maxDataClass, pricePerMtokUsd: price } = routing.tiers[tier];
    const said = {
      tier,
      model: nameOf(models.text),
      input_usd: price.input,
      output_usd: price.output,
    };
    if (tier === "local") {
      const to = { kind: "port", port: port ?? 0, data_class: maxDataClass } as const;
      return port === undefined ? [] : [{ ...said, to }];
    }
    const url = providers.get(provider)?.url;
    if (url === undefined || maxDataClass === "local_only") return [];
    return [{ ...said, to: { kind: "address", url, data_class: maxDataClass } }];
  });
}

/** What a change would have to say to get these models. Undefined when none can. */
function choiceOf(models: Models): Pick<SetupSet, "local" | "cloud"> | undefined {
  const { routing, providers, llamaServerPort: port } = models;
  if (routing?.status !== "active") return undefined;
  const { tiers, maxBudget, maxWeeklyBudget } = routing;
  const model = nameOf(tiers.local.models.text);
  const { provider } = tiers.small;
  const modelOf = ({ models: { text }, pricePerMtokUsd }: Tiers["small"]) => ({
    name: nameOf(text),
    input_usd: pricePerMtokUsd.input,
    output_usd: pricePerMtokUsd.output,
  });
  const choice = {
    // Port 0 is not valid: a model without a server is more than a change can say.
    local: model === NONE ? null : { model, port: port ?? 0 },
    cloud:
      provider === NONE
        ? null
        : {
            provider,
            url: providers.get(provider)?.url,
            small: modelOf(tiers.small),
            large: modelOf(tiers.large),
            window_usd: maxBudget,
            week_usd: maxWeeklyBudget,
          },
  };
  const change = { local: choice.local, cloud: choice.cloud && { ...choice.cloud, key: "keep" } };
  const frame = { jsonrpc: "2.0", id: 1, method: "setup.preview", params: { change } };
  if (!validate("local-request", frame).ok || !isUsable(change as SetupChange)) return undefined;
  const said = choice as Pick<SetupSet, "local" | "cloud">;
  const bare = (of: Tiers) =>
    Object.values(of).map(
      ({ endpoint: _, todo: __, ...tier }: Tiers["local"] | Tiers["small"]) => tier,
    );
  return isDeepStrictEqual(bare(tiersFor(said, classesOf(routing))), bare(tiers))
    ? said
    : undefined;
}

export function setupNow(models: Models): SetupNow {
  const { kind, routing } = models;
  if (kind !== "readable" || !routing) return { kind: kind === "none" ? kind : "unreadable" };
  const choice = choiceOf(models);
  const tiers = tiersOf(models);
  if (choice) return { kind: "set", ...choice, tiers };
  const { maxBudget: window_usd = null, maxWeeklyBudget: week_usd = null } = routing;
  return { kind: "by_hand", window_usd, week_usd, tiers };
}

/** The providers that a tier uses, by their names. */
export const providersInUse = ({ routing, providers }: Models): Map<string, Remote> =>
  new Map(
    CLOUD_TIERS.flatMap((tier) => {
      const name = routing?.tiers[tier].provider ?? NONE;
      const remote = providers.get(name);
      return remote ? [[name, remote] as const] : [];
    }),
  );

/** The first tier that the main agent may use and that can answer: it is set up, and a budget lets a call through. */
export function mainTier(models: Models): Tier | null {
  const { kind, routing } = models;
  const job = routing?.jobs.main_agent;
  if (kind !== "readable" || routing?.status !== "active" || !job) return null;
  const isPaidOn = Boolean(routing.maxBudget && routing.maxWeeklyBudget);
  const asking = {
    id: "setup",
    tier: job.tier,
    mark: TYPED.dataClass,
    begin: () => undefined,
  };
  const there = tiersOf(models);
  const first = [job.tier, ...job.fallback, job.offlineTier].find((name) => {
    const tier = there.find((it) => it.tier === name);
    const isFree = tier && (tier.input_usd ?? 0) + (tier.output_usd ?? 0) === 0;
    const remote =
      tier?.to.kind === "address" && models.providers.get(routing.tiers[tier.tier].provider);
    return (
      tier &&
      (isFree || isPaidOn) &&
      (!remote || isKeyFor(remote)) &&
      routeOf(routing, "main_agent", tier.tier, asking) !== undefined
    );
  });
  return (first as Tier | undefined) ?? null;
}
