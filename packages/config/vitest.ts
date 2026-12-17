import { defineConfig } from "vitest/config";

/** Shared base Vitest config. Packages may spread it; stubs use an inline config. */
export const baseConfig = defineConfig({
  test: { include: ["src/**/*.test.ts"] },
});
