import { listFixtures, readFixtureJson, readRepoFile } from "@hn/testkit";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { DATA_CLASS_KEY, DataClass, ModelRouting, ModelTier, REFINEMENTS, specs } from "./index";

const C04 = "c04-routing-clearance";
const C27 = "c27-active-routing-complete";
const FIXTURES = "model-routing/v0";

type Json = Record<string, unknown>;
const shipped = (): Json =>
  JSON.parse(readRepoFile("apps/host/config/model-routing.default.json")) as Json;

/** `doc` with the value at the dotted `path` replaced, or removed when `value` is undefined. */
function set(doc: Json, path: string, value: unknown): Json {
  const out = structuredClone(doc);
  const keys = path.split(".");
  const last = keys.pop() as string;
  const parent = keys.reduce<Json>((cur, k) => cur[k] as Json, out);
  if (value === undefined) delete parent[last];
  else parent[last] = value;
  return out;
}

function issues(value: unknown): { code: string; path: string }[] {
  expect(ModelRouting, "ModelRouting is exported").toBeDefined();
  return (ModelRouting.safeParse(value).error?.issues ?? []).map((i) => ({
    code: i.code,
    path: i.path.join("."),
  }));
}
const paths = (value: unknown): string[] => issues(value).map((i) => i.path);

const PRICES = { input: 1, output: 2 };
/** The shipped file with every placeholder filled: a complete active routing. */
const active = (): Json =>
  Object.entries({
    status: "active",
    maxBudget: 5,
    "tiers.local.models": {
      text: "local:example-text",
      vision: "local:example-vision",
      embedding: "local:example-embedding",
    },
    "tiers.small.provider": "example-cloud",
    "tiers.small.models.text": "cloud:example-small",
    "tiers.small.pricePerMtokUsd": PRICES,
    "tiers.large.provider": "example-cloud",
    "tiers.large.models.text": "cloud:example-large",
    "tiers.large.pricePerMtokUsd": PRICES,
  }).reduce((doc, [path, value]) => set(doc, path, value), shipped());

describe("model-routing (ADR-0025)", () => {
  it("is published under its spec id and names its refinements", () => {
    expect(ModelRouting).toBeDefined();
    expect(specs["model-routing"]).toBe(ModelRouting);
    expect(Object.keys(REFINEMENTS)).toEqual(expect.arrayContaining([C04, C27]));
    const json = z.toJSONSchema(ModelRouting) as Json;
    expect(json["x-hn-refine"]).toEqual([C04, C27]);
  });

  it("C-27 parses the shipped default, whose jobs and fallbacks name only tiers", () => {
    expect(issues(shipped())).toEqual([]);
    const { jobs, fallbackOrder } = ModelRouting.parse(shipped());
    const used = Object.values(jobs).flatMap((j) => [j.tier, j.offlineTier, ...j.fallback]);
    for (const tier of [...used, ...fallbackOrder]) {
      if (tier !== undefined && tier !== "queue") expect(ModelTier.options).toContain(tier);
    }
  });

  it.each([
    "jobs.main_agent.tier",
    "jobs.main_agent.offlineTier",
    "jobs.main_agent.fallback.0",
    "fallbackOrder.0",
  ])("C-27 rejects a model ID at %s", (path) => {
    expect(paths(set(shipped(), path, "cloud:example-large"))).toContain(path);
  });

  it("C-04 every spec field declares a data class", () => {
    expect(ModelRouting).toBeDefined();
    const bare: string[] = [];
    const walk = (node: unknown, at: string): void => {
      if (typeof node !== "object" || node === null) return;
      for (const [key, sub] of Object.entries(node)) {
        if (key === "properties") {
          for (const [name, prop] of Object.entries(sub as Record<string, Json>)) {
            const dataClass = prop[DATA_CLASS_KEY] as DataClass;
            if (!DataClass.options.includes(dataClass)) bare.push(`${at}/${name}`);
          }
        }
        walk(sub, `${at}/${key}`);
      }
    };
    walk(z.toJSONSchema(ModelRouting), "");
    expect(bare).toEqual([]);
  });

  it.each(["small", "large"])("C-04 JSON Schema never clears %s for local_only", (tier) => {
    expect(ModelRouting).toBeDefined();
    expect(z.toJSONSchema(ModelRouting)).toHaveProperty(
      `properties.tiers.properties.${tier}.properties.maxDataClass.enum`,
      ["pseudonymizable", "shareable"],
    );
  });

  // [path changed in the shipped file, new value (undefined removes it), issue path if different]
  const rejected: [string, unknown, string?][] = [
    ["version", "1.0"],
    ["status", "retired"],
    ["maxBudget", -1],
    ["maxWeeklyBudget", -1],
    ["tiers.large", undefined],
    ["tiers.local.provider", "example-cloud"],
    ["tiers.small.provider", ""],
    ["tiers.local.models.text", "cloud:example-small"],
    ["tiers.small.models.text", "local:example-text"],
    ["tiers.small.maxDataClass", "local_only"],
    ["tiers.large.maxDataClass", "local_only"],
    ["tiers.small.pricePerMtokUsd.input", -1],
    ["jobs.main_agent.offlineTier", "small"],
    ["jobs.reader_text.model", "audio"],
    ["jobs.reader_text.tools", "all"],
    ["jobs.reader_text.output", "json"],
    ["jobs.reader_text.source", "guess"],
    ["jobs.reader_text.fallback", []],
    ["jobs.reader_text.fallback.0", "local"],
    ["fallbackRules.localOnlyNeverFallsBackToCloud", false],
    ["fallbackRules.childNeverWiderThanParent", false],
    // c04-routing-clearance
    ["jobs.compaction.maxDataClass", "shareable"],
    ["jobs.compaction.model", "text"],
    ["jobs.compaction.offlineTier", "local"],
    ["jobs.main_agent.maxDataClass", undefined],
    ["jobs.main_agent.maxDataClass", "local_only"],
    ["jobs.reader_text.tier", "small", "jobs.reader_text.maxDataClass"],
    ["jobs.reader_text.fallback", ["large", "queue"], "jobs.reader_text.maxDataClass"],
    ["tiers.small.maxDataClass", "shareable", "jobs.main_agent.maxDataClass"],
    ["jobs.compaction.fallback", ["small", "queue"]],
    ["jobs.pack_architect.model", "vision"],
    ["tiers.local.models.vision", undefined, "jobs.reader_image.model"],
    ["jobs.main_agent.fallback", ["queue", "large"]],
    ["jobs.main_agent.fallback", ["large"]],
    ["jobs.main_agent.fallback", ["large", "large", "queue"]],
    ["fallbackOrder", ["large", "small"]],
    ["fallbackOrder", ["large", "large", "queue"]],
    ["tiers.local.maxDataClass", "shareable", "jobs.main_agent.maxDataClass"],
    ["jobs.reader_image.fallback", ["small", "queue"], "jobs.reader_image.model"],
  ];
  it.each(rejected)("rejects %s = %j", (path, value, at = path) => {
    const found = paths(set(shipped(), path, value));
    expect(found.filter((p) => p === at || p.startsWith(`${at}.`))).not.toEqual([]);
  });

  it("C-04 requires a job's model in its offline tier", () => {
    const doc = [
      ["tiers.small.models.vision", "cloud:example-vision"],
      ["tiers.large.models.vision", "cloud:example-vision"],
      ["jobs.main_agent.model", "vision"],
    ].reduce((d, [path, value]) => set(d, path as string, value), shipped());
    expect(issues(doc)).toEqual([]);
    expect(paths(set(doc, "tiers.local.models.vision", undefined))).toContain(
      "jobs.main_agent.model",
    );
  });

  it.each([
    "",
    "tiers",
    "tiers.local",
    "tiers.local.models",
    "tiers.small.pricePerMtokUsd",
    "jobs.compaction",
    "fallbackRules",
  ])("rejects an unknown key in object '%s'", (at) => {
    const path = at === "" ? "extra" : `${at}.extra`;
    expect(issues(set(shipped(), path, 1))).toContainEqual({ code: "unrecognized_keys", path: at });
  });

  // Lengths, plus rules a refinement also catches: JSON Schema and Rust only have the structural one.
  const long = (n: number, prefix = "") => prefix.padEnd(n + 1, "x");
  it.each([
    ["$comment", long(2048), "too_big"],
    ["version", long(64, "1.0.1").replaceAll("x", "0"), "too_big"],
    ["tiers.small.provider", long(64), "too_big"],
    ["tiers.small.models.text", long(128, "cloud:"), "too_big"],
    ["tiers.local.endpoint", long(256), "too_big"],
    ["tiers.local.todo", long(512), "too_big"],
    ["jobs.main_agent.note", long(512), "too_big"],
    ["fallbackRules.note", long(512), "too_big"],
    ["jobs.reader_text.model", "audio", "invalid_value"],
    ["fallbackOrder", [], "too_small"],
    ["fallbackOrder", ["large", "small", "small", "queue"], "too_big"],
  ])("rejects %s = %j structurally", (path, value, code) => {
    expect(issues(set(shipped(), path, value))).toContainEqual({ code, path });
  });

  it("rejects a job name longer than 64", () => {
    const job = { tier: "inherit", fallback: ["queue"], source: "proposed" };
    const path = `jobs.${long(64)}`;
    expect(paths(set(shipped(), path, job))).toContain(path);
  });

  it("rejects a job name outside /^[a-z][a-z0-9_]*$/", () => {
    const job = { tier: "inherit", fallback: ["queue"], source: "proposed" };
    expect(paths(set(shipped(), "jobs.Bad-Name", job))).toContain("jobs.Bad-Name");
  });

  it("C-27 refuses the shipped placeholders once the file is active", () => {
    expect(paths(set(shipped(), "status", "active"))).toEqual(
      expect.arrayContaining([
        "maxBudget",
        "tiers.local.models.text",
        "tiers.small.provider",
        "tiers.small.models.text",
        "tiers.small.pricePerMtokUsd.input",
        "tiers.large.pricePerMtokUsd.output",
      ]),
    );
  });

  it("C-27 accepts a complete active file", () => {
    expect(issues(active())).toEqual([]);
  });

  it.each([
    ["maxBudget", null],
    ["maxBudget", undefined],
    ["tiers.large.pricePerMtokUsd.output", null],
    ["tiers.large.provider", "TODO-cloud-provider"],
    ["tiers.local.models.embedding", "local:todo-embedding"],
  ])("C-27 an active file rejects %s = %j", (path, value) => {
    expect(issues(set(active(), path, value))).toEqual([{ code: "custom", path }]);
  });

  it("accepts an active file without a weekly budget: hostd then pays for nothing", () => {
    expect(issues({ ...active(), maxWeeklyBudget: undefined })).toEqual([]);
    expect(issues({ ...active(), maxWeeklyBudget: 20 })).toEqual([]);
  });

  it.each(["draft.json", "active.json"])("accepts fixture valid/%s", (file) => {
    expect(issues(readFixtureJson(`${FIXTURES}/valid/${file}`))).toEqual([]);
  });

  const invalid = listFixtures(`${FIXTURES}/invalid`).filter((f) => !f.endsWith(".expect.json"));
  it.each(invalid)("rejects fixture invalid/%s with the issue in its .expect.json", (file) => {
    const name = `${FIXTURES}/invalid/${file.replace(/\.json$/, ".expect.json")}`;
    const { code, path } = readFixtureJson<{ code: string; path: string[] }>(name);
    const found = issues(readFixtureJson(`${FIXTURES}/invalid/${file}`));
    expect(found).toContainEqual({ code, path: path.join(".") });
  });
});
