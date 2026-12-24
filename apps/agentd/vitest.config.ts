import { defineConfig } from "vitest/config";

// *.bun.test.ts starts agentd itself and runs under `bun test`.
export default defineConfig({
  test: { include: ["src/**/*.test.ts"], exclude: ["**/*.bun.test.ts"] },
});
