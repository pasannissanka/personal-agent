/** Loads the pack that ships with the app and says what its agents ask for (ADR-0016, ADR-0038). */
import {
  DataClass,
  ModelTier,
  type RegistryAuthor,
  RegistryKind,
  type RegistryObject,
  type RegistryState,
} from "@hn/spec-schema";
import { validateAgent } from "@hn/validate";
import { isRuleBody, mintScope, type RunScope } from "../harness/permissions/index";
// Generated from packs/core by `pnpm specs:gen`. Trusted: it is part of this build (C-30).
import corePack from "./core-pack.json";
import { RegistryError } from "./errors";
import type { BodyCheck, Registry } from "./index";
import { packOf, parseObject, promptClassOf, VENDOR_PACK } from "./projector";
import { checkQuery, checkSurface } from "./surfaces";

const VENDOR: RegistryAuthor = "vendor";
/** The way to `active`. Nothing leads there from `retired`. */
const NEXT: Partial<Record<RegistryState, RegistryState>> = {
  draft: "validated",
  validated: "shadow",
  shadow: "active",
  deprecated: "active",
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string" && value !== "";
const issue = (isValid: boolean, code: string) => (isValid ? [] : [{ code }]);

/** Throws when a field is missing or wrong. */
function definitionFrom(body: RegistryObject["body"]): { tier: ModelTier; scope: RunScope } {
  // The limit on depth is the host's (C-11).
  return {
    tier: ModelTier.parse(body.model),
    scope: mintScope({ ...body, spawnDepth: 1 } as unknown as RunScope),
  };
}

/** Body checks for the kinds that the core pack or the user has. The others get theirs in P4. */
export const coreChecks: Partial<Record<RegistryKind, BodyCheck>> = {
  pack: ({ manifest, system }) => {
    const prompts = Array.isArray(system) ? system : [undefined];
    const isValid = prompts.every((p) => isObject(p) && isText(p.name) && isText(p.prompt));
    return issue(isObject(manifest) && isValid, "pack.invalid_body");
  },
  agent: (body) => {
    definitionFrom(body);
    return issue(isText(body.prompt), "agent.no_prompt");
  },
  memory: ({ scope, sections }) => {
    const isSection = (s: unknown) =>
      isObject(s) && isText(s.id) && isText(s.text) && DataClass.safeParse(s.dataClass).success;
    const isValid = scope === "global" && Array.isArray(sections) && sections.every(isSection);
    return issue(isValid, "memory.invalid_body");
  },
  permission: (body) => issue(isRuleBody(body), "permission.invalid_body"),
  query: checkQuery,
  surface: checkSurface,
};

/** What `validateAgent` can find besides a body of the wrong shape. */
const AGENT_ISSUES: readonly string[] = ["forbidden_tool", "unknown_tool", "unknown_output_schema"];

/**
 * The checks of a running node. `tools` gives the names of its tools. The vendor's agents still have fields that the
 * spec does not know, and name tools that are not built yet, so only the others must fit the spec (ADR-0049). Two active
 * agents of one id would leave nobody to start, so another pack cannot have one (ADR-0050).
 */
export const nodeChecks = (tools: () => ReadonlySet<string>): typeof coreChecks => ({
  ...coreChecks,
  agent: (body, object, registry) => {
    const { author, id } = object;
    const isTaken = registry
      .active("agent")
      .some((other) => other.id === id && packOf(other) !== packOf(object));
    if (isTaken) return [{ code: "agent.id_taken" }];
    if (author === VENDOR) return coreChecks.agent?.(body, object, registry) ?? [];
    const known = tools();
    const [first] = validateAgent(body, { author, known });
    if (first) {
      return [{ code: `agent.${AGENT_ISSUES.includes(first.code) ? first.code : "invalid_body"}` }];
    }
    // `validateAgent` knows every core tool. One that is not built yet would come to the agent later, without a question.
    const isBuilt = (tool: string) => tool.endsWith("*") || known.has(tool);
    return issue((body.tools as string[]).every(isBuilt), "agent.unknown_tool");
  },
});

/** What the user is told that an agent may do (ADR-0050). Null when no run could start with this body. */
export function grantsOf(object: Pick<RegistryObject, "author" | "body">) {
  try {
    const { tier, scope } = definitionFrom(object.body);
    return {
      tools: [...scope.tools],
      disallowed_tools: [...scope.disallowedTools],
      tier,
      data_clearance: scope.dataClearance,
      risk_ceiling: scope.riskCeiling,
      prompt_class: promptClassOf(object),
      max_turns: scope.maxTurns,
      max_budget_usd: scope.maxBudget,
    };
  } catch {
    return null;
  }
}

/** What the agent's definition asks for. Undefined unless exactly one active agent has that id. */
export function agentDefinition(registry: Pick<Registry, "active">, id: string) {
  const [object, ...others] = registry.active("agent").filter((o) => o.id === id);
  return object && others.length === 0 ? definitionFrom(object.body) : undefined;
}

/**
 * Makes exactly these objects of the vendor's core pack active and returns how many changes that took. Each change is
 * an event of its own, so after a crash the next call goes on from there. What ships with the app needs no approval.
 */
export function installPack(registry: Registry, objects: readonly unknown[] = corePack): number {
  let changes = 0;
  const change = (ref: string, to: RegistryState) => {
    registry.changeState(ref, to, "system");
    changes++;
  };
  // A surface is checked against the queries in force, so its queries come first.
  const wanted = objects
    .map(parseObject)
    .sort((a, b) => Number(a.kind === "surface") - Number(b.kind === "surface"));
  // An id of the app's own agents is the app's. A user's agent that had it before stays in the registry, out of force.
  for (const { ref, object } of registry.inForce("agent")) {
    const isOurs = object.author === VENDOR && packOf(object) === VENDOR_PACK;
    if (!isOurs && wanted.some(({ kind, id }) => kind === "agent" && id === object.id)) {
      change(ref, "deprecated");
    }
  }
  for (const object of wanted) {
    const known = registry.find(object);
    let state = known?.object.state ?? "draft";
    let ref = known?.ref;
    if (known?.object.content_hash !== object.content_hash) {
      // Refused when this version is known with other content.
      ref = registry.submit(object, VENDOR);
      changes++;
    }
    while (state !== "active") {
      const next = NEXT[state];
      if (!next) throw new RegistryError("registry.version_exists", "this version is retired");
      change(ref as string, next);
      state = next;
    }
  }
  // Else an agent that a newer app no longer has would stay in force.
  const isWanted = ({ kind, id }: RegistryObject) =>
    wanted.some((object) => object.kind === kind && object.id === id);
  for (const object of RegistryKind.options.flatMap((kind) => registry.active(kind))) {
    if (object.author !== VENDOR || packOf(object) !== VENDOR_PACK || isWanted(object)) continue;
    const ref = registry.find(object)?.ref;
    if (ref) change(ref, "deprecated");
  }
  return changes;
}
