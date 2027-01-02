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
    const hash = await integrityOf(a.files, "$SELF/server");
    expect(hash).toMatch(/^sha512-[A-Za-z0-9+/]{86}==$/);
    expect(await integrityOf(b.files, "$SELF/server")).toBe(hash);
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
    const before = await integrityOf(t.files, "$SELF/server");
    change(t);
    expect(await integrityOf(t.files, "$SELF/server")).not.toBe(before);
  });

  test("covers a program outside the files", async () => {
    const t = tree();
    const before = await integrityOf(t.files, t.outside);
    fs.writeFileSync(t.outside, "synthetic other runtime");
    expect(await integrityOf(t.files, t.outside)).not.toBe(before);
  });

  test("refuses what it cannot read, and another kind of file", async () => {
    const t = tree();
    const gone = join(t.files, "..", "gone");
    await expect(integrityOf(gone, "$SELF/server")).rejects.toEqual(CHANGED);
    await expect(integrityOf(t.files, gone)).rejects.toEqual(CHANGED);
    expect((await runProgram("mkfifo", [t.at("pipe")])).code).toBe(0);
    await expect(integrityOf(t.files, "$SELF/server")).rejects.toEqual(CHANGED);
  });
});
