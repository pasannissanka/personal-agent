// `hn conversations` through a running hostd. Without a jail, with a scripted model.
import { afterEach, expect, test } from "bun:test";
import { connectLocal } from "../transport/index";
import { cleanUp, cleanups, running } from "./running.bun.test";

afterEach(cleanUp);

const TIME = /\w{3},? \d{1,2} \w{3,4}, \d{2}:\d{2} [^\s:]+/g;
const NONE = "There is no such conversation. `hn conversations` lists them.";

/** hostd after these `hn ask` commands, and the ids of the conversations, the latest first. */
async function after(...questions: string[][]) {
  let answers = 0;
  const node = await running({ next: () => `synthetic answer ${++answers}\n\u001b[31mred` });
  for (const words of questions) expect((await node.hn(["ask", ...words])).code).toBe(0);
  const said = async (...args: string[]) =>
    (await node.hn(["conversations", ...args])).out.replaceAll(TIME, "<time>");
  const ids = (await said()).match(/^[0-9A-HJKMNP-TV-Z]{26}/gm) ?? [];
  return { ...node, said, ids };
}

test("hn conversations lists them and shows one, the oldest question first, and no text looks like a line of hn", async () => {
  const { hn, said, ids } = await after(
    ["first\nsynthetic"],
    ["--continue", "and", "then"],
    ["other"],
  );
  const [other = "", first = ""] = ids;
  expect(await said()).toBe(
    `${other}  <time>\n    other\n${first}  <time>\n    first\n    synthetic`,
  );
  const answer = (n: number) => `Answer:\n    synthetic answer ${n}\n    \\u001b[31mred`;
  expect(await said("show", first.toLowerCase())).toBe(
    `Question, <time>:\n    first\n    synthetic\n${answer(1)}\nQuestion, <time>:\n    and then\n${answer(2)}`,
  );
  expect(await hn(["conversations", "show", "01JZZZZZZZZZZZZZZZZZZZZZZZ"])).toMatchObject({
    code: 1,
    out: "",
    err: NONE,
  });
}, 30_000);

test("hn conversations delete says what it does and asks; then the conversation is gone", async () => {
  const { hn, said, ids } = await after(["keep"], ["drop", "this"]);
  const [drop = "", keep = ""] = ids;
  for (const answer of [undefined, "", "n", "delete"]) {
    const kept = await hn(["conversations", "delete", drop], answer);
    expect(kept).toMatchObject({ code: 1, out: "", asked: ["Delete this conversation? [y/N]"] });
    expect(kept.err).toContain("drop this");
    expect(kept.err).toContain("never shown or sent to a model again");
    expect(kept.err).toContain("stays in the event log of this node, and saved notes stay");
    expect(kept.err).toEndWith("Nothing was deleted.");
  }
  expect(await said()).toContain("drop this");
  const gone = await hn(["conversations", "delete", drop], "y");
  expect(gone).toMatchObject({ code: 0, out: "The conversation is deleted." });
  expect(await said()).toBe(`${keep}  <time>\n    keep`);
  const again = await hn(["conversations", "delete", drop], "y");
  expect(again).toMatchObject({ code: 1, err: NONE, asked: [] });
  expect((await hn(["conversations", "delete", keep], "y")).code).toBe(0);
  expect(await said()).toBe("There are no conversations.");
}, 30_000);

test("a conversation is not deleted while an agent works in it, and shows that it has no answer yet", async () => {
  const { hn, dataDir } = await running({ silent: "hold" });
  const ended = Promise.withResolvers<void>();
  const me = await connectLocal({
    dataDir,
    onEvent: ({ method }) => method === "run.ended" && ended.resolve(),
  });
  cleanups.push(() => me.close());
  const started = await me.request("ask", { text: "hold this", typed: true });
  if (started.status !== "started") throw new Error(started.status);
  const { run_id } = started;
  expect(await hn(["conversations", "delete", run_id], "y")).toMatchObject({
    code: 1,
    err: expect.stringContaining("An agent works in this conversation."),
  });
  const show = () => hn(["conversations", "show", run_id]);
  expect((await show()).out).toEndWith("No answer yet: the agent works on it or waits for you.");
  await me.request("run.cancel", { run_id });
  await ended.promise;
  expect((await show()).out).toEndWith("\nCancelled.");
}, 30_000);

test("only one id is taken, and no word for all of them", async () => {
  const { hn } = await running();
  const id = "01JZZZZZZZZZZZZZZZZZZZZZZZ";
  for (const args of [["delete"], ["delete", "all"], ["delete", id, id], ["show"], [id]]) {
    expect(await hn(["conversations", ...args], "y")).toMatchObject({ code: 2, asked: [] });
  }
}, 30_000);
