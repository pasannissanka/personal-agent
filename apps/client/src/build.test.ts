import { expect, it } from "vitest";
import script from "../build.sh?raw";
import { scripts } from "../package.json";

it("C-20 C-21 the build sends no telemetry and takes in no .env file", () => {
  expect(scripts.build).toBe("bash build.sh");
  const [before] = script.split("pnpm exec expo");
  for (const name of ["EXPO_NO_TELEMETRY", "EXPO_OFFLINE", "EXPO_NO_DOTENV"]) {
    expect(before).toMatch(new RegExp(`^export .*\\b${name}=1\\b`, "m"));
  }
  expect(before).toMatch(/^unset "\$\{!EXPO_PUBLIC_@\}"$/m);
});
