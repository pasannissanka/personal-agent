import { ModelRouting } from "@hn/spec-schema";
import { describe, expect, it } from "vitest";
import { type JobContext, targetsFor } from "./index";
import { routing } from "./routing.fixture";

const run = "run-1";
const ids = (job: string, context: Partial<JobContext> = {}) =>
  targetsFor(routing(), job, { run, ...context }).map((t) => `${t.tier}=${t.modelId}`);
const small = "small=cloud:test-small";
const large = "large=cloud:test-large";
const local = "local=local:test-text";

describe("targetsFor", () => {
  it("uses a routing that the schema accepts, draft and active", () => {
    for (const status of ["draft", "active"] as const)
      expect(ModelRouting.safeParse(routing(status)).success).toBe(true);
    expect(targetsFor(routing(), "solo", { run })).toEqual([
      { job: "solo", tier: "small", modelId: "cloud:test-small" },
    ]);
  });

  it.each<[string, string, Partial<JobContext>, string[]]>([
    ["tier then own fallback", "main_agent", {}, [small, large]],
    ["own order, not fallbackOrder", "pack_architect", {}, [large, small]],
    ["queue only, no global fallback", "solo", {}, [small]],
    ["the job's model kind", "reader_image", {}, ["local=local:test-vision"]],
    ["inherit: parent only", "compaction", { parent: "large" }, [large]],
    ["offline: offlineTier", "main_agent", { offline: true }, [local]],
    ["offline: local tier", "reader_image", { offline: true }, ["local=local:test-vision"]],
    ["offline: cloud only", "pack_architect", { offline: true }, []],
    ["offline inherit, local parent", "compaction", { offline: true, parent: "local" }, [local]],
    ["offline inherit, cloud parent", "compaction", { offline: true, parent: "small" }, []],
  ])("%s", (_name, job, context, expected) => {
    expect(ids(job, context)).toEqual(expected);
  });

  it("throws llm.no_parent for an inherit job without a parent", () => {
    expect(() => ids("compaction")).toThrow("llm.no_parent");
  });

  it.each(["nope", "constructor", "__proto__", "toString", "embeddings"])(
    "throws llm.unknown_job for %s",
    (job) => {
      expect(() => ids(job)).toThrow("llm.unknown_job");
    },
  );
});
