import { builtinEnvironments, type Environment } from "vitest/runtime";

/**
 * happy-dom, with modules as Node loads them. For a browser Vite rewrites `new URL(…, import.meta.url)`, and then
 * @hn/testkit cannot find the fixtures.
 */
export default {
  ...builtinEnvironments["happy-dom"],
  name: "dom-with-files",
  viteEnvironment: "ssr",
} satisfies Environment;
