import { expect, test } from "vitest";
import { Beside } from "./beside";

const SEEN = { mark: "local_only", untrusted: true } as const;
const CLEAN = { mark: "shareable", untrusted: false };

test("C-04 C-19 the marks of children that are up together only rise, and end with the last one", () => {
  const beside = new Beside();
  const heard: string[] = [];
  const leaveA = beside.enter(undefined, () => heard.push("a"));
  beside.rise({ mark: "pseudonymizable", untrusted: false });
  const leaveB = beside.enter({ mark: "shareable", untrusted: true }, () => heard.push("b"));
  expect(beside.marks).toEqual({ mark: "pseudonymizable", untrusted: true });
  beside.rise({ mark: "shareable", untrusted: false });
  expect(heard).toEqual(["a", "a", "b"]);
  beside.rise(SEEN);
  leaveA();
  leaveA();
  // It can have left with b what it had seen.
  expect(beside.marks).toEqual(SEEN);
  leaveB();
  expect([beside.marks, beside.size]).toEqual([CLEAN, 0]);
});
