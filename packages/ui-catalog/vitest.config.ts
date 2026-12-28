import { defineConfig } from "vitest/config";

export default defineConfig({
  // The web build of React Native, as in the desktop app. Phones use React Native itself.
  resolve: { alias: { "react-native": "react-native-web" } },
  test: {
    include: ["src/**/*.test.{ts,tsx}"],
    environment: "happy-dom",
    server: { deps: { inline: ["react-native-web"] } },
  },
});
