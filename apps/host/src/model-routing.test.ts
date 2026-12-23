import { readRepoFile } from "@hn/testkit";
import { validate } from "@hn/validate";
import { expect, test } from "vitest";

// Here as well as in spec-schema: CI tests only affected packages, and a changed config affects this one.
test("C-04 the shipped model routing fits its schema", () => {
  const shipped = JSON.parse(readRepoFile("apps/host/config/model-routing.default.json"));
  expect(validate("model-routing", shipped)).toEqual({ ok: true, value: shipped });
});
