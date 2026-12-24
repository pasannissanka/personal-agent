import type { ModelRouting } from "@hn/spec-schema";
import type { ModelRequest } from "@openai/agents-core";

const price = { input: 1, output: 1 };
const cloud = (name: string) => ({
  provider: "example",
  models: { text: `cloud:test-${name}` },
  maxDataClass: "pseudonymizable" as const,
  pricePerMtokUsd: price,
});
const job = (tier: "local" | "small" | "large", fallback: ("large" | "small" | "queue")[]) => ({
  tier,
  maxDataClass: "pseudonymizable" as const,
  fallback,
  source: "plan" as const,
});

/** `fallbackOrder` differs from every job's own list on purpose. */
export const routing = (status: "draft" | "active" = "draft"): ModelRouting => ({
  version: "1.0.0",
  status,
  maxBudget: 1,
  tiers: {
    local: {
      provider: "local",
      models: { text: "local:test-text", vision: "local:test-vision", embedding: "local:test-emb" },
      maxDataClass: "local_only",
      pricePerMtokUsd: price,
    },
    small: cloud("small"),
    large: { ...cloud("large"), endpoint: "https://vendor.example.com" },
  },
  jobs: {
    main_agent: { ...job("small", ["large", "queue"]), offlineTier: "local" },
    pack_architect: job("large", ["small", "queue"]),
    solo: job("small", ["queue"]),
    reader_image: { ...job("local", ["queue"]), model: "vision" },
    embeddings: { ...job("local", ["queue"]), model: "embedding" },
    compaction: { tier: "inherit", fallback: ["queue"], source: "plan" },
  },
  fallbackOrder: ["small", "large", "queue"],
  fallbackRules: {
    localOnlyNeverFallsBackToCloud: true,
    childNeverWiderThanParent: true,
    source: "plan",
  },
});

export const request = (over: Partial<ModelRequest> = {}): ModelRequest => ({
  systemInstructions: "Be brief.",
  input: "hello",
  modelSettings: {},
  tools: [],
  outputType: "text",
  handoffs: [],
  tracing: false,
  ...over,
});
