import { defineConfig } from "vitest/config";

export default defineConfig({
  // The web build of React Native, as in the desktop app. Phones use React Native itself.
  resolve: { alias: { "react-native": "react-native-web" } },
  ssr: { noExternal: ["react-native-web"] },
  test: {
    include: ["src/**/*.test.{ts,tsx}"],
    environment: "./vitest.dom.config.ts",
    server: { deps: { inline: ["react-native-web"] } },
  },
});
