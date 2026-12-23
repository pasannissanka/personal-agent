import { configDefaults, defineConfig } from "vitest/config";

// *.bun.test.ts needs bun:ffi and runs under `bun test` (ADR-0027).
export default defineConfig({
  test: { include: ["src/**/*.test.ts"], exclude: [...configDefaults.exclude, "**/*.bun.test.ts"] },
});
