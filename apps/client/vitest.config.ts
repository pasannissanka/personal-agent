import { defineConfig } from "vitest/config";

export default defineConfig({
  // As the web export does.
  resolve: { alias: { "react-native": "react-native-web" } },
  test: {
    include: ["src/**/*.test.{ts,tsx}"],
    environment: "happy-dom",
    server: { deps: { inline: ["react-native-web"] } },
  },
});
