import { readFixtureJson } from "@hn/testkit";
import { describe, expect, it } from "vitest";
import { McpServer } from "./index";

const notes = () => readFixtureJson<McpServer>("mcp-server/v0/valid/notes.json");
const issuesOf = (value: unknown) =>
  (McpServer.safeParse(value).error?.issues ?? []).map(({ code, path }) => ({ code, path }));

describe("mcp-server (ADR-0057)", () => {
  it("defines each approved tool once", () => {
    const doc = notes();
    expect(issuesOf(doc)).toEqual([]);
    expect(issuesOf({ ...doc, tools: [...doc.tools, doc.tools[0]] })).toEqual([
      { code: "custom", path: ["tools", 2, "name"] },
    ]);
  });

  it("C-04 runs the rules of the manifest", () => {
    const doc = notes();
    const manifest = { ...doc.manifest, data_out: "shareable" };
    expect(issuesOf({ ...doc, manifest })).toEqual([
      { code: "custom", path: ["manifest", "data_out"] },
    ]);
  });
});
