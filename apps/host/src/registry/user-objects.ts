/** What the user changes in the registry over a local client: first a preview, then the same with its hash (ADR-0050). */
import { createHash } from "node:crypto";
import type { LocalRequest, LocalResponse, RegistryObject } from "@hn/spec-schema";
import { compareRules } from "../harness/permissions/index";
import { canonicalJson } from "../store/index";
import { RegistryError } from "./errors";
import type { Registry } from "./index";
import { contentHash } from "./projector";

export type ObjectChange = Extract<LocalRequest, { method: "object.preview" }>["params"]["change"];
type Preview = Extract<LocalResponse["result"], { status: "change" }>;

interface Plan {
  /** The user's object that would no longer be in force. */
  replaces: string | null;
  /** The new one. */
  object?: RegistryObject;
  effect: Preview["effect"];
}

const notFound = () => new RegistryError("registry.not_found", "no such object is in force");
const notYours = () => new RegistryError("registry.not_yours", "someone else made this object");

/** What the change would do now. Throws when the user cannot make it. */
function plan(registry: Registry, change: ObjectChange): Plan {
  const rules = registry.inForce("permission");
  /** With `without` out of force and `body` in force. */
  const effect = (without: string | null, body?: RegistryObject["body"]): Plan["effect"] => {
    const rest = rules.filter(({ ref }) => ref !== without).map(({ object }) => object.body);
    const before = rules.map(({ object }) => object.body);
    return { kind: "permission", ...compareRules(before, body ? [...rest, body] : rest) };
  };

  if (change.action === "retire") {
    const { ref } = change;
    const object = registry.get(ref);
    if (object?.state !== "active") throw notFound();
    if (object.author !== "user") throw notYours();
    // Agents follow with WS02-P4-06. No other kind is the client's to change (C-16).
    if (object.kind !== "permission") throw notFound();
    return { replaces: ref, effect: effect(ref) };
  }

  const { kind, id, version, body } = change;
  if (kind !== "permission") {
    throw new RegistryError("registry.unsupported_kind", "the host cannot add this kind yet");
  }
  if (registry.isTaken(kind, id)) throw notYours();
  const claim = { kind, id, version, author: "user", state: "draft", body } as const;
  // Checked before it is hashed, which takes only plain JSON.
  registry.check({ ...claim, content_hash: `sha256:${"0".repeat(64)}` });
  const object: RegistryObject = { ...claim, content_hash: contentHash(claim) };
  if (registry.find(object)) {
    throw new RegistryError("registry.version_exists", "this version was submitted before");
  }
  const old = rules.find((o) => o.object.id === id && o.object.pack === undefined);
  const replaces = old?.ref ?? null;
  return { replaces, object, effect: effect(replaces, body) };
}

const hashOf = (change: ObjectChange, { replaces, effect }: Plan) =>
  `sha256:${createHash("sha256").update(canonicalJson({ change, replaces, effect })).digest("hex")}`;

/** Changes nothing. */
export function previewChange(registry: Registry, change: ObjectChange): Preview {
  const planned = plan(registry, change);
  const { replaces, effect } = planned;
  return { status: "change", change_hash: hashOf(change, planned), replaces, effect };
}

/**
 * Makes the change that the user agreed to. Works everything out again, and does nothing when that gives another hash.
 * The caller has authenticated the user.
 */
export function applyChange(registry: Registry, change: ObjectChange, agreed: string): void {
  const planned = plan(registry, change);
  if (hashOf(change, planned) !== agreed) {
    throw new RegistryError("registry.changed", "the change would do something else now");
  }
  const { object, replaces } = planned;
  if (object) {
    const ref = registry.submit(object, "user");
    // The last step also takes the old version out of force, in the same transaction.
    for (const to of ["validated", "shadow", "active"] as const) {
      registry.changeState(ref, to, "user");
    }
  } else if (replaces !== null) {
    for (const to of ["deprecated", "retired"] as const) registry.changeState(replaces, to, "user");
  }
}
