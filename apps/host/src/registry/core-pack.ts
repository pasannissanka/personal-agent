/** Loads the pack that ships with the app and says what its agents ask for (ADR-0016, ADR-0038). */
import {
  DataClass,
  ModelTier,
  type RegistryAuthor,
  RegistryKind,
  type RegistryObject,
  type RegistryState,
} from "@hn/spec-schema";
import { isRuleBody, mintScope, type RunScope } from "../harness/permissions/index";
// Generated from packs/core by `pnpm specs:gen`. Trusted: it is part of this build (C-30).
import corePack from "./core-pack.json";
import { type BodyCheck, type Registry, RegistryError } from "./index";
import { packOf, parseObject, VENDOR_PACK } from "./projector";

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
};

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
  const wanted = objects.map(parseObject);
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
