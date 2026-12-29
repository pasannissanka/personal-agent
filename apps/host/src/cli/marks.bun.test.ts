// What a start of hostd leaves for the starter (ADR-0054).
import { afterEach, beforeEach, expect, test } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StartMarks } from "../update/index";
import { type Io, runCli } from "./index";

let dir = "";
beforeEach(() => {
  dir = fs.mkdtempSync(join(tmpdir(), "hn-start-"));
  fs.writeFileSync(join(dir, "version-marks"), "1.3.0 starts 1\n");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const said: string[] = [];
async function run(args: string[], more: Partial<Io> = {}) {
  said.length = 0;
  const say = (line: string) => void said.push(line);
  const env = { HN_DATA_DIR: dir, HN_NODE_KEY_PLACE: "file" };
  const marks = new StartMarks("1.3.0");
  const code = await runCli(args, {
    env,
    out: say,
    err: say,
    stop: AbortSignal.abort(),
    marks,
    ...more,
  });
  return [code, fs.readFileSync(join(dir, "version-marks"), "utf8")];
}

test("a hostd that serves is good, and a stop afterwards changes nothing", async () => {
  expect(await run([])).toEqual([0, "1.3.0 good\n"]);
});

test("a hostd that cannot open its database says why", async () => {
  await run([]);
  for (const name of fs.readdirSync(dir))
    if (/^node\.db(-|$)/.test(name)) fs.rmSync(join(dir, name));
  fs.writeFileSync(join(dir, "node.db"), "no database ".repeat(1000));
  fs.writeFileSync(join(dir, "version-marks"), "1.3.0 starts 1\n");
  const [code, marks] = await run([]);
  expect(code).toBe(1);
  expect(marks).toMatch(/^1\.3\.0 starts 1 [a-z]+\.[a-z_]+\n$/);
});

test("a wrong setting is not the fault of the version", async () => {
  fs.writeFileSync(join(dir, "settings.json"), '{"colour":1}');
  expect(await run([])).toEqual([78, ""]);
});

test("a command such as hn status marks nothing, and names the version that failed", async () => {
  fs.writeFileSync(join(dir, "version-marks"), "1.2.0 good\n1.3.0 failed store.rolled_back\n");
  expect((await run(["status"]))[0]).toBe(1);
  expect(said.slice(1)).toEqual([
    "hostd: not running",
    "update: version 1.3.0 failed (store.rolled_back)",
  ]);
});
