import type { Routing } from "./record";

const cloud = (name: string) => ({
  provider: "example",
  models: { text: `cloud:test-${name}` },
  maxDataClass: "pseudonymizable" as const,
  // One token in or out costs a millionth of these.
  pricePerMtokUsd: { input: 1000, output: 2000 },
});

export const routing = (status: "draft" | "active"): Routing => ({
  version: "1.0.0",
  status,
  maxBudget: 1,
  tiers: {
    local: {
      provider: "local",
      models: { text: "local:test-text", vision: "local:test-vision", embedding: "local:test-emb" },
      maxDataClass: "local_only",
      pricePerMtokUsd: { input: 0, output: 0 },
    },
    small: cloud("small"),
    large: cloud("large"),
  },
  jobs: {
    main_agent: {
      tier: "small",
      maxDataClass: "pseudonymizable",
      fallback: ["large", "queue"],
      source: "plan",
    },
  },
  fallbackOrder: ["small", "large", "queue"],
  fallbackRules: {
    localOnlyNeverFallsBackToCloud: true,
    childNeverWiderThanParent: true,
    source: "plan",
  },
});
