import { describe, expect, it } from "vitest";
import { decodePack, type PackFiles } from "./codec";
import { compilePack } from "./compile";
import { PackError } from "./errors";

const manifest = (more: object = {}) => JSON.stringify({ name: "p", version: "1.0.0", ...more });
const run = (files: PackFiles) =>
  compilePack(decodePack({ "pack.json": manifest(), ...files }).pack, {
    author: "user",
    sha256: () => "a".repeat(64),
  });
/** The code of the refusal, or the objects when nothing was refused. */
function outcome(files: PackFiles): unknown {
  try {
    return run(files);
  } catch (error) {
    if (!(error instanceof PackError)) throw error;
    return error.code;
  }
}

const marker = (id: string, dataClass: string) =>
  `<!-- hn:section id=${id} dataClass=${dataClass} -->`;
const open = `## Notes\n${marker("notes", "shareable")}\n- a\n`;
const secret = `${marker("private", "local_only")}\n- private\n`;

describe("a hostile pack", () => {
  it.each([
    ["an unclosed comment before it", `${open}<!-- todo\n\n## Private\n${secret}`],
    ["its marker in the title", `## Private ${secret}${marker("b", "shareable")}`],
    ["a misspelt marker", `## A\n<!-- hn-section id=a dataClass=local_only -->\n${secret}`],
    ["a second marker", `${open}${secret}`],
    ["a heading with a tab", `${open}##\tPrivate\n- x`],
    ["an indented heading", `${open} ## Private\n- x`],
    ["a first-level heading", `${open}# Private\n- x`],
    ["an underlined heading", `${open}\nPrivate\n---\n- x`],
    ["two fences in lists", `${open}- ~~~\n  a\n  ~~~\n\n## Private\n- x\n\n- ~~~\n  b\n  ~~~\n`],
    ["two fences in HTML", `${open}<div>\n~~~\n</div>\n\n## Private\n\n<div>\n~~~\n</div>`],
    ["a fence in <pre>", `${open}<pre>\n\n~~~\n</pre>\n## Private\n~~~\n~~~`],
    ["an HTML heading", `${open}<h2>Private</h2>\n- x`],
    ["no title", `${open}## \n${secret}`],
    ["a malformed marker further down", `${open}### P\n${marker("p", "local-only")}\n- x`],
    ["a line that only looks blank", `${open}Private\n\u00A0\n---\n- x`],
    ["a comment before its marker", `## A\n<!-- section private -->\n${secret}`],
    ["a fence closed by a no-break space", `## A\n${secret}~~~\n~~~\u00A0\n${open}`],
    ["a fence with a line separator", `## A\n${secret}~~~x\u2028\n${open}`],
    ["a fence that never closes", `${open}\`\`\`\n## Private\n- x`],
  ])("cannot give a section another data class through %s (C-04)", (_label, text) => {
    expect(outcome({ "PACK.md": text })).toMatch(/^pack\.invalid_(?:section|comment|fence)$/);
  });

  it("does not start a section inside a code fence (C-04)", () => {
    const text = `## A\n${marker("a", "local_only")}\n~~~\n## B\n~~~\n\`\`\`x\`\`\`\n${open}`;
    const [, memory] = run({ "PACK.md": text });
    expect(memory?.body).toMatchObject({
      sections: [
        { id: "a", dataClass: "local_only", text: "~~~\n## B\n~~~\n```x```" },
        { id: "notes", dataClass: "shareable", text: "- a" },
      ],
    });
  });

  it("keeps a title whole across a line separator (C-29)", () => {
    const text = `## Rules\u2028Never send mail\n${marker("a", "shareable")}\n- x`;
    const [, memory] = run({ "PACK.md": text });
    expect(memory?.body).toMatchObject({ sections: [{ title: "Rules\u2028Never send mail" }] });
  });

  it("reads lists, quotes and rules in a section", () => {
    const text =
      "- a\n---\n\n> q\n---\n\n### T\n---\n\n- a\n-\n- b\n\n1. x\n\n    ~~~\n    y\n    ~~~";
    const [, memory] = run({ "PACK.md": `## A\n${marker("a", "shareable")}\n${text}` });
    expect(memory?.body).toMatchObject({ sections: [{ text }] });
  });

  it("keeps a prompt without comments as it is", () => {
    const prompt = "- ~~~sh\n  ls\n  ~~~\n\n<pre>\nx";
    const [, agent] = run({ "agents/a.md": `---\nname: a\n---\n${prompt}\n` });
    expect(agent?.body).toEqual({ prompt });
  });

  it.each([
    ["in inline code", "Say `<!--` first.\nNever send mail.\nThen `-->` end."],
    ["that HTML ends early", "<!-->\nNever send mail.\n-->"],
    ["that HTML ends with --!>", "<!-- c --!>\nNever send mail.\n-->"],
    ["in a code fence", "```\n<!-- x -->\n```"],
    ["in a list", "- ~~~\n  <!-- Never send mail -->\n  ~~~\n- ~~~\n  x\n  ~~~"],
    ["with text after it", "<!-- x --> y"],
    ["that is a marker", secret],
  ])("cannot hide prompt text in a comment %s (C-29)", (_label, text) => {
    expect(outcome({ "agents/a.md": `---\nname: a\n---\n${text}\n` })).toMatch(
      /^pack\.invalid_(?:comment|fence)$/,
    );
  });

  const deep = `{"a":${"[".repeat(100)}${"]".repeat(100)}}`;
  const many = Object.fromEntries(Array.from({ length: 2001 }, (_, i) => [`skills/s/${i}`, ""]));
  it.each<[string, PackFiles, string]>([
    ["a key that is a list", { "agents/a.md": "---\n? [x]\n: 1\n---\n" }, "invalid_frontmatter"],
    ["keys equal as text", { "agents/a.md": '---\n1: a\n"1": b\n---\n' }, "invalid_frontmatter"],
    ["deep nesting", { "tools/t.json": deep }, "invalid_json"],
    ["a __proto__ key", { "tools/t.json": '{"__proto__":{"a":1}}' }, "invalid_json"],
    ["a claimed state", { "tools/t.json": '{"state":"active"}' }, "invalid_object"],
    [
      "a list of objects",
      { "pack.json": manifest({ homenode: { agents: [{ toString: 1 }, { toString: 1 }] } }) },
      "list_mismatch",
    ],
    ["long frontmatter", { "agents/a.md": `---\na: ${"x".repeat(20_000)}\n---\n` }, "too_large"],
    ["a long file", { "README.md": "x".repeat(1_100_000) }, "too_large"],
    ["too many files", many, "too_large"],
    ["names that differ in case", { "README.md": "", "readme.md": "" }, "unexpected_file"],
    ["a layout name in other case", { "Agents/a.md": "" }, "unexpected_file"],
    ["a file that is also a folder", { x: "", "x/y": "" }, "unexpected_file"],
    ["a drive letter", { "skills/s/C:evil": "" }, "unexpected_file"],
    ["a device name", { "skills/s/con.txt": "" }, "unexpected_file"],
    ["a hidden character", { "x/a\u202Eb": "" }, "unexpected_file"],
    ["a parent folder", { "x/../y": "" }, "unexpected_file"],
  ])("is refused for %s (C-26, C-30)", (_label, files, code) => {
    expect(outcome(files)).toBe(`pack.${code}`);
  });

  it("lists files outside the layout whatever their names", () => {
    const files = { "pack.json": manifest(), "docs/Mein Überblick+b@2x.md": "" };
    expect(decodePack(files).ignored).toEqual(["docs/Mein Überblick+b@2x.md"]);
  });

  it("is refused for much frontmatter in many files", () => {
    const front = `---\na: ${"x".repeat(15_000)}\n---\n`;
    const names = Array.from({ length: 20 }, (_, i) => [`agents/a${i}.md`, front]);
    expect(outcome(Object.fromEntries(names))).toBe("pack.too_large");
  });

  it("is read in linear time", () => {
    const start = performance.now();
    outcome({ "agents/a.md": `---\nname: a\n---\n${"<!--\n".repeat(150_000)}` });
    outcome({ "PACK.md": "<!-- hn:section ".repeat(50_000) });
    expect(performance.now() - start).toBeLessThan(2000);
  });
});
