import { afterAll, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hostileToolLists, runProgram } from "@hn/testkit";
import { integrityOf, pinOf } from "./pins";

const schema = { type: "object", properties: { query: { type: "string" }, limit: {} } };
const TOOLS = [
  { name: "search", description: "Synthetic search.", inputSchema: schema },
  { name: "create_page", description: "Synthetic page.", inputSchema: { type: "object" } },
];

describe("pinOf", () => {
  test("is a hash that no order changes", () => {
    const inputSchema = { properties: { limit: {}, query: { type: "string" } }, type: "object" };
    const [search, create] = TOOLS as [(typeof TOOLS)[number], (typeof TOOLS)[number]];
    expect(pinOf(TOOLS)).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(pinOf([create, { ...search, inputSchema }])).toBe(pinOf(TOOLS));
  });

  test("C-16 every change of the hostile corpus changes it", () => {
    for (const [label, changed] of hostileToolLists(TOOLS))
      expect([label, pinOf(changed)]).not.toEqual([label, pinOf(TOOLS)]);
    expect(pinOf([{ ...TOOLS[0], name: "find" } as never, TOOLS[1] as never])).not.toBe(
      pinOf(TOOLS),
    );
  });
});

const SELF = ["$SELF/server"];
const roots: string[] = [];
afterAll(() => {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
});

/** A small installed server, and a program beside it. */
function tree() {
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "hn-pins-")));
  roots.push(root);
  const files = join(root, "files");
  fs.mkdirSync(join(files, "lib"), { recursive: true });
  fs.writeFileSync(join(files, "server"), "synthetic server", { mode: 0o755 });
  fs.writeFileSync(join(files, "lib", "a.js"), "synthetic a", { mode: 0o644 });
  fs.symlinkSync("lib/a.js", join(files, "link"));
  const outside = join(root, "runtime");
  fs.writeFileSync(outside, "synthetic runtime", { mode: 0o755 });
  return { files, outside, at: (name: string) => join(files, name) };
}
type Tree = ReturnType<typeof tree>;
const CHANGED = expect.objectContaining({ name: "McpError", code: "mcp.files_changed" });

describe.skipIf(process.platform === "win32")("integrityOf", () => {
  test("is the same for the same files in another place", async () => {
    const [a, b] = [tree(), tree()];
    const hash = await integrityOf(a.files, SELF);
    expect(hash).toMatch(/^sha512-[A-Za-z0-9+/]{86}==$/);
    expect(await integrityOf(b.files, SELF)).toBe(hash);
  });

  test.each<[string, (t: Tree) => void]>([
    ["content", (t) => fs.writeFileSync(t.at("lib/a.js"), "synthetic b")],
    ["an added file", (t) => fs.writeFileSync(t.at("lib/b.js"), "")],
    ["an added directory", (t) => fs.mkdirSync(t.at("empty"))],
    ["a removed file", (t) => fs.rmSync(t.at("lib/a.js"))],
    ["a renamed file", (t) => fs.renameSync(t.at("lib/a.js"), t.at("lib/b.js"))],
    ["the executable bit", (t) => fs.chmodSync(t.at("lib/a.js"), 0o755)],
    [
      "the target of a link",
      (t) => {
        fs.rmSync(t.at("link"));
        fs.symlinkSync("server", t.at("link"));
      },
    ],
  ])("changes with %s", async (_, change) => {
    const t = tree();
    const before = await integrityOf(t.files, SELF);
    change(t);
    expect(await integrityOf(t.files, SELF)).not.toBe(before);
  });

  test("covers a program outside the files", async () => {
    const t = tree();
    const before = await integrityOf(t.files, [t.outside]);
    fs.writeFileSync(t.outside, "synthetic other runtime");
    expect(await integrityOf(t.files, [t.outside])).not.toBe(before);
  });

  /** A fifo beside the files. */
  const fifo = async (t: Tree) => {
    const path = join(t.files, "..", "pipe");
    expect((await runProgram("mkfifo", [path])).code).toBe(0);
    return path;
  };

  test("covers a file that an argument names", async () => {
    const t = tree();
    const command = [...SELF, "--quiet", t.outside];
    const before = await integrityOf(t.files, command);
    fs.writeFileSync(t.outside, "synthetic other script");
    expect(await integrityOf(t.files, command)).not.toBe(before);
  });

  test("ignores an argument that names no file", async () => {
    const t = tree();
    const args = ["--quiet", "runtime", join(t.files, "..", "gone"), `--config=${t.outside}`];
    expect(await integrityOf(t.files, [...SELF, ...args])).toBe(await integrityOf(t.files, SELF));
  });

  test.each<[string, (t: Tree) => string | Promise<string>]>([
    ["a directory", (t) => join(t.files, "..")],
    ["a device", () => "/dev/zero"],
    ["a fifo", fifo],
  ])("refuses an argument that is %s", async (_, path) => {
    const t = tree();
    const command = [...SELF, await path(t)];
    await expect(integrityOf(t.files, command)).rejects.toEqual(CHANGED);
  });

  test("covers what a link that leads out of the files leads to", async () => {
    const t = tree();
    fs.symlinkSync("../runtime", t.at("out"));
    const before = await integrityOf(t.files, SELF);
    fs.writeFileSync(t.outside, "synthetic other runtime");
    expect(await integrityOf(t.files, SELF)).not.toBe(before);
  });

  test.each<[string, (t: Tree) => string | Promise<string>]>([
    ["a directory", (t) => join(t.files, "..")],
    ["a device", () => "/dev/zero"],
    ["a fifo", fifo],
  ])("refuses a link that leads out to %s", async (_, target) => {
    const t = tree();
    fs.symlinkSync(await target(t), t.at("out"));
    await expect(integrityOf(t.files, SELF)).rejects.toEqual(CHANGED);
  });

  test("takes a link to a directory among the files", async () => {
    const t = tree();
    fs.symlinkSync("lib", t.at("alias"));
    await expect(integrityOf(t.files, SELF)).resolves.toMatch(/^sha512-/);
  });

  test("refuses a device as the program, and does not read it", async () => {
    await expect(integrityOf(tree().files, ["/dev/zero"])).rejects.toEqual(CHANGED);
  }, 2000);

  test("refuses what it cannot read, and another kind of file", async () => {
    const t = tree();
    const gone = join(t.files, "..", "gone");
    await expect(integrityOf(gone, SELF)).rejects.toEqual(CHANGED);
    await expect(integrityOf(t.files, [gone])).rejects.toEqual(CHANGED);
    expect((await runProgram("mkfifo", [t.at("pipe")])).code).toBe(0);
    await expect(integrityOf(t.files, SELF)).rejects.toEqual(CHANGED);
  });
});
