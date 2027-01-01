import { readFileSync } from "node:fs";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Result, SetupBridge } from "../bridge";
import type { Change } from "./form";
import { SetupWindow } from "./setup";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

let cleanUp = () => {};
beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse("2026-03-02T09:00:00Z") });
});
afterEach(() => {
  cleanUp();
  document.body.innerHTML = "";
  vi.useRealTimers();
});
const pass = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));

const FIXTURES = `${import.meta.dirname}/../../../../specs/fixtures/local-response/v1/valid`;
const answer = (name: string) =>
  JSON.parse(readFileSync(`${FIXTURES}/${name}.json`, "utf8")).result as Result;
const NONE = answer("setup-none");
const SET = answer("setup");
const CHANGE = answer("setup-change");
const APPLIED = answer("setup-applied");
const KEY = "synthetic-key-0000";
const HASH = `sha256:${"ab".repeat(32)}`;

/** Each answer once, in this order: a result, a code that the app throws, or an answer that comes later. */
async function open(...answers: (Result | string | Promise<Result>)[]) {
  let now: Result | undefined;
  const request = vi.fn(async (method: string, _params: unknown): Promise<Result> => {
    // Before each preview the window reads the setup again. It is as before, unless an answer says otherwise.
    const [ahead] = answers;
    const isNew = typeof ahead === "object" && "status" in ahead && ahead.status === "setup";
    if (method === "setup.read" && now && !isNew && ahead !== "no_answer") return now;
    const next = answers.shift();
    if (next === undefined) throw new Error("no more answers");
    if (typeof next === "string") throw next;
    const answer = await next;
    if (answer.status === "setup") now = answer;
    return answer;
  });
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  act(() => root.render(<SetupWindow bridge={{ request } as unknown as SetupBridge} />));
  cleanUp = () => act(() => root.unmount());
  await pass();
  const field = (label: string) =>
    box.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
  const type = (label: string, text: string) => {
    const input = field(label);
    if (!input) throw new Error(`no field ${label}`);
    // React hears only of a value that the element itself got.
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")?.set?.call(input, text);
    act(() => void input.dispatchEvent(new Event("input", { bubbles: true })));
  };
  const press = async (label: string) => {
    const all = [...box.querySelectorAll<HTMLElement>("button, [role=checkbox]")];
    const found = all.find((one) => (one.getAttribute("aria-label") ?? one.textContent) === label);
    if (!found) throw new Error(`no button ${label}`);
    await pass(600);
    act(() => found.click());
    await pass();
  };
  const text = () => box.textContent ?? "";
  /** The requests after the reading. */
  const asked = () => request.mock.calls.filter(([method]) => method !== "setup.read");
  /** What the request with this number would change. */
  const change = (call: number) =>
    (asked()[call - 1]?.[1] as { change: Change } | undefined)?.change ?? expect.fail("not sent");
  return { request, asked, change, field, type, press, text, box };
}
type Window = Awaited<ReturnType<typeof open>>;

const CLOUD = {
  "A short name for the provider": "example-cloud",
  "Address of its API": "https://api.example.com/v1",
  "Model for everyday questions": "synthetic-small",
  "USD for a million input tokens": "1",
  "USD for a million output tokens": "5",
  "USD that may be spent in 8 hours": "1",
  "USD that may be spent in a week": "5",
};
async function fillCloud({ press, type }: Window, more: Record<string, string> = {}) {
  await press("Use a cloud provider");
  for (const [label, text] of Object.entries({ ...CLOUD, ...more })) type(label, text);
}
const refused = (code: string, detail?: string) =>
  ({ status: "refused", code, ...(detail && { detail }) }) as Result;

it("sets up a model on this computer, from nothing to done", async () => {
  const plan = answer("setup-change-to-local");
  const window = await open(NONE, plan, APPLIED);
  const { request, type, press, text } = window;
  expect(text()).toContain("No model is set up yet.");
  await press("Use a model on this computer");
  type("Name of the model", "synthetic-local");
  await press("Show what changes");
  const change = { local: { model: "synthetic-local", port: 8080 }, cloud: null };
  expect(request).toHaveBeenLastCalledWith("setup.preview", { change });
  expect(text()).toContain("Nothing is saved yet.");
  expect(text()).toContain("goes to port 8080 of this computer.");
  expect(text()).toContain("No cloud provider is used.");
  expect(window.box.querySelector("input")).toBeNull();
  await press("Check and save");
  expect(request).toHaveBeenLastCalledWith("setup.apply", { change, change_hash: HASH });
  expect(text()).toContain("The new setup is in use");
  expect(text()).toContain("One small call to the model server on this computer got an answer.");
});

it("C-04 ADR-0047 shows which data goes where and what it may cost, before anything is saved", async () => {
  const window = await open(NONE, CHANGE);
  await fillCloud(window, {
    "Stronger model for hard work": "synthetic-large",
  });
  window.type("Stronger model: USD for a million input tokens", "3");
  window.type("Stronger model: USD for a million output tokens", "15");
  await window.press("Show what changes");
  const text = window.text();
  expect(text).toContain(
    "What you type to the main agent, and what it may see, goes to example-cloud.",
  );
  expect(text).toContain(
    "synthetic-small, at https://api.example.com/v1, $1.00 in and $5.00 out for a million tokens. It may get what you type and other personal data, but nothing private.",
  );
  expect(text).toContain("It may get only data that may be shared.");
  expect(text).toContain(
    "on port 8080 of this computer, free. The program at this port may get all data, also private.",
  );
  expect(text).toContain("$1.00 in 8 hours, $5.00 in a week");
  expect(text).toContain("example-cloud is checked first, with one small paid call.");
  expect(window.asked().map(([method]) => method)).toEqual(["setup.preview"]);
});

it("ADR-0047 says that paid calls stay off without a budget, and which model is free", async () => {
  const window = await open(NONE, answer("setup-change-without-budget"));
  await fillCloud(window, {
    "USD that may be spent in 8 hours": "",
    "USD that may be spent in a week": "",
  });
  await window.press("Show what changes");
  expect(window.change(1).cloud).toMatchObject({ window_usd: 0, week_usd: 0 });
  expect(window.text()).toContain("Paid calls stay off, because a budget is missing.");
  expect(window.text()).toContain("synthetic-free has no price, so it is free here");
  expect(window.text()).toContain("synthetic-free, at https://api.example.com/v1, free.");
});

it("says which server has answered and which one nobody has checked, also in the end", async () => {
  const window = await open(
    NONE,
    answer("setup-change-unchecked"),
    answer("setup-applied-unchecked"),
  );
  await fillCloud(window);
  await window.press("Show what changes");
  expect(window.text()).toContain("stays unchecked, because no budget allows a call.");
  window.type("Key of example-cloud", KEY);
  await window.press("Check and save");
  expect(window.text()).toContain("to the model server on this computer got an answer.");
  expect(window.text()).toContain("No call has checked example-cloud.");
  expect(window.text()).not.toContain("No call has checked the model server");
});

it("C-04 shows the setup that is in use now, also when it changed after the window had read it", async () => {
  const { before } = CHANGE as Extract<Result, { status: "setup_change" }>;
  const changed = { status: "setup", setup: before, key_stored: false, changed_at: null } as Result;
  const window = await open(NONE, changed, CHANGE);
  await fillCloud(window);
  await window.press("Show what changes");
  expect(window.text()).toContain("NowOn this computer");
  expect(window.text()).not.toContain("it is not in use");
});

it("C-04 reads the setup again when the window comes to the front, and keeps what the user has filled in", async () => {
  const other = structuredClone(SET) as Extract<Result, { status: "setup" }>;
  if (other.setup.kind !== "set" || !other.setup.cloud) throw new Error("no cloud");
  other.setup.cloud.url = "https://other.example.com/v1";
  const { field, type } = await open(SET, other, SET);
  const focus = () => act(async () => void window.dispatchEvent(new Event("focus")));
  await focus();
  expect(field("Address of its API")?.value).toBe("https://other.example.com/v1");
  type("Model for everyday questions", "synthetic-other");
  await focus();
  expect(field("Model for everyday questions")?.value).toBe("synthetic-other");
  expect(field("Address of its API")?.value).toBe("https://other.example.com/v1");
});

it("says when the node uses another port than the one that was typed", async () => {
  const window = await open(NONE, answer("setup-change-to-local"));
  await window.press("Use a model on this computer");
  window.type("Name of the model", "synthetic-local");
  window.type("Port of the model server", "9000");
  await window.press("Show what changes");
  expect(window.text()).toContain("Your node uses port 8080 and not 9000");
});

describe("the key", () => {
  it("C-21 goes to hostd once, and is nowhere in the page after it", async () => {
    let finish = (_: Result) => {};
    const later = new Promise<Result>((resolve) => {
      finish = resolve;
    });
    const logs = (["log", "info", "warn", "error", "debug"] as const).map((name) =>
      vi.spyOn(console, name),
    );
    const window = await open(NONE, CHANGE, later);
    const { request, field, type, press, text, box } = window;
    await fillCloud(window);
    // Not asked for before the user has seen where it goes.
    expect(box.querySelector("input[type=password]")).toBeNull();
    await press("Show what changes");
    const input = field("Key of example-cloud");
    expect(input?.type).toBe("password");
    expect(input?.autocomplete).toBe("off");
    type("Key of example-cloud", KEY);
    await press("Check and save");
    expect(window.asked()[1]?.[1]).toMatchObject({ change_hash: HASH, key: KEY });
    // It is gone as soon as it is sent.
    expect(input?.value).toBe("");
    expect(box.outerHTML).not.toContain(KEY);
    expect(text()).toContain("Checking with one small call.");
    await act(async () => finish(APPLIED));
    expect(text()).toContain("The key of example-cloud is in the vault of your node.");
    expect(box.outerHTML).not.toContain(KEY);
    const sent = request.mock.calls.filter((call) => JSON.stringify(call).includes(KEY));
    expect(sent).toHaveLength(1);
    expect(JSON.stringify([{ ...localStorage }, { ...sessionStorage }])).not.toContain(KEY);
    for (const log of logs) expect(JSON.stringify(log.mock.calls)).not.toContain(KEY);
  });

  it.each(["", "two words", "schlüssel"])(
    "C-21 is not sent when it cannot be one: %j",
    async (wrong) => {
      const window = await open(NONE, CHANGE);
      await fillCloud(window);
      await window.press("Show what changes");
      window.type("Key of example-cloud", wrong);
      await window.press("Check and save");
      expect(window.asked()).toHaveLength(1);
      expect(window.text()).toContain("That is no key");
      expect(window.field("Key of example-cloud")?.value).toBe("");
    },
  );

  it("stays as it is when the address stays, and another one can take its place", async () => {
    const window = await open(SET, CHANGE, CHANGE);
    const keyOf = (call: number) => window.change(call).cloud?.key;
    expect(window.field("Address of its API")?.value).toBe("https://api.example.com/v1");
    await window.press("Show what changes");
    expect(keyOf(1)).toBe("keep");
    expect(window.box.querySelector("input")).toBeNull();
    await window.press("Back");
    await window.press("Replace the stored key");
    await window.press("Show what changes");
    expect(keyOf(2)).toBe("replace");
    expect(window.field("Key of example-cloud")).not.toBeNull();
  });

  it("C-21 is asked for again with another address, because it serves only the one that it was given for", async () => {
    const window = await open(SET, CHANGE);
    window.type("Address of its API", "https://other.example.com/v1");
    await window.press("Show what changes");
    expect(window.change(1).cloud?.key).toBe("set");
  });

  it("is asked for when hostd has none any more", async () => {
    const window = await open(SET, refused("key_mismatch", "setup.no_key"), CHANGE);
    await window.press("Show what changes");
    expect(window.change(2).cloud?.key).toBe("set");
    expect(window.field("Key of example-cloud")).not.toBeNull();
  });
});

it("C-21 says so when a stored key that the window did not know of is replaced", async () => {
  const window = await open(NONE, refused("key_mismatch", "setup.key_exists"), CHANGE);
  await fillCloud(window);
  await window.press("Show what changes");
  expect(window.change(2).cloud?.key).toBe("replace");
  expect(window.text()).toContain("The stored key of example-cloud is replaced");
});

describe("what can go wrong", () => {
  it.each([
    ["not_running", "Your node is not running"],
    ["busy", "Another change of the setup is under way"],
    ["failed", "Your node could not do that"],
  ])("a preview that ends with %s promises no second try", async (code, says) => {
    const window = await open(NONE, code);
    await fillCloud(window);
    await window.press("Show what changes");
    expect(window.text()).toContain(says);
    expect(window.text()).not.toContain("by itself");
  });

  const WRONG: [label: string, text: string, says: string][] = [
    ["A short name for the provider", "Example Cloud", "Use up to 64 of a-z"],
    ["Address of its API", "http://api.example.com/v1", "It has to begin with https"],
    ["Address of its API", "https://synthetic@api.example.com", "It has to begin with https"],
    ["Address of its API", "https://API.example.com/v1", "It has to begin with https"],
    ["Model for everyday questions", "two words", "no spaces"],
    ["USD for a million input tokens", "1,50", "a number with a point"],
    ["USD that may be spent in a week", "-1", "a number with a point"],
  ];
  it.each(WRONG)("the field %s does not take %j", async (label, wrong, says) => {
    const window = await open(NONE);
    await fillCloud(window, { [label]: wrong });
    await window.press("Show what changes");
    expect(window.text()).toContain(says);
    expect(window.field(label)?.getAttribute("aria-invalid")).toBe("true");
    expect(window.asked()).toHaveLength(0);
  });

  it("neither of the two is chosen", async () => {
    const window = await open(NONE);
    await window.press("Show what changes");
    expect(window.text()).toContain("Choose at least one of the two");
    expect(window.asked()).toHaveLength(0);
  });

  const CHECKS = [
    ["cloud_unauthorized", "example-cloud does not accept the key"],
    ["cloud_not_found", "does not know the model, or the address is wrong"],
    ["cloud_unreachable", "example-cloud cannot be reached"],
    ["cloud_something_new", "example-cloud has trouble"],
    ["local_unreachable", "Nothing can be reached on port 8080"],
    ["local_no_model", "Something answered, but not like a model"],
  ] as const;
  it.each(CHECKS)(
    "the small call ends with %s: it says why, and the setup before stays",
    async (detail, says) => {
      const window = await open(NONE, CHANGE, refused("check_failed", `setup.${detail}`), APPLIED);
      await fillCloud(window);
      await window.press("Show what changes");
      window.type("Key of example-cloud", KEY);
      await window.press("Check and save");
      expect(window.text()).toContain(says);
      expect(window.text()).toContain("Nothing was changed, and the setup before stays in force.");
      expect(window.field("Key of example-cloud")?.value).toBe("");
      // The change is still there to try again.
      window.type("Key of example-cloud", KEY);
      await window.press("Check and save");
      expect(window.text()).toContain("The new setup is in use");
    },
  );

  it("the setup was changed meanwhile: it reads it again and keeps what was filled in", async () => {
    const window = await open(NONE, CHANGE, refused("changed"), SET);
    await fillCloud(window, { "A short name for the provider": "other-cloud" });
    await window.press("Show what changes");
    window.type("Key of other-cloud", KEY);
    await window.press("Check and save");
    expect(window.text()).toContain("The setup was changed meanwhile");
    expect(window.field("A short name for the provider")?.value).toBe("other-cloud");
  });

  it("no answer to a change: it does not say that nothing was changed, and shows what is in force", async () => {
    const window = await open(NONE, answer("setup-change-to-local"), "no_answer", "no_answer", SET);
    await window.press("Use a model on this computer");
    window.type("Name of the model", "synthetic-other");
    await window.press("Show what changes");
    await window.press("Check and save");
    await pass(3000);
    expect(window.text()).toContain("did not say whether it made the change");
    expect(window.text()).not.toContain("Nothing was changed");
    expect(window.field("Name of the model")?.value).toBe("synthetic-local");
  });

  it("the node is not running: it says so, and goes on by itself", async () => {
    const window = await open("not_running", NONE);
    expect(window.text()).toContain("Your node is not running");
    await pass(3000);
    expect(window.text()).toContain("No model is set up yet.");
    expect(window.text()).not.toContain("Your node is not running");
  });

  it.each([
    ["setup-by-hand", "was written by hand"],
    ["setup-unreadable", "are not valid"],
  ])("a setup that it cannot show as a form: %s", async (name, says) => {
    const window = await open(answer(name));
    expect(window.text()).toContain(says);
  });
});

it("takes no press on Save right after the change came on the screen", async () => {
  const window = await open(NONE, answer("setup-change-to-local"));
  await window.press("Use a model on this computer");
  window.type("Name of the model", "synthetic-local");
  await window.press("Show what changes");
  const save = [...window.box.querySelectorAll("button")].find(
    (one) => one.textContent === "Check and save",
  );
  act(() => save?.click());
  await pass();
  expect(window.asked()).toHaveLength(1);
});
