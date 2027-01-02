/** What a connector is pinned to: the definitions of its approved tools, and the files of a local server (C-16). */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readdir, readlink } from "node:fs/promises";
import { join } from "node:path";
import type { HostTool } from "../../harness/dispatch/index";
import { canonicalJson } from "../../store/index";
import { isObject, McpError, type Session } from "./session";

/** A tool by the name that its server has for it. The rest is the server's text (C-29). */
export type ToolDefinition = { readonly name: string } & Pick<
  HostTool,
  "description" | "inputSchema"
>;

/** The same for the same definitions, in whatever order. */
export function pinOf(tools: readonly ToolDefinition[]): string {
  const lines = tools.map(({ name, description, inputSchema }) =>
    canonicalJson([name, description, inputSchema]),
  );
  return `sha256:${createHash("sha256").update(lines.sort().join("\n")).digest("hex")}`;
}

const MAX_PAGES = 32;
/** As in the spec `mcp-server`. */
const NAME = /^[A-Za-z0-9_.-]{1,128}$/;
const MAX_DESCRIPTION = 16_384;
/** Fixed, so that no definition can use up the stack of whoever reads it. */
const MAX_DEPTH = 48;

const deeperThan = (levels: number, value: unknown): boolean =>
  typeof value === "object" &&
  value !== null &&
  (levels === 0 || Object.values(value).some((item) => deeperThan(levels - 1, item)));

/** Undefined for a tool that the user could not approve. */
function definitionOf(tool: unknown): ToolDefinition | undefined {
  if (!isObject(tool)) return undefined;
  const { name, description, inputSchema } = tool;
  if (typeof name !== "string" || !NAME.test(name)) return undefined;
  if (typeof description !== "string" || description === "") return undefined;
  if (description.length > MAX_DESCRIPTION) return undefined;
  if (!isObject(inputSchema) || deeperThan(MAX_DEPTH, inputSchema)) return undefined;
  return { name, description, inputSchema };
}

/** Every tool that the server lists now. One that it lists twice, or that nobody could approve, is left out. */
export async function readTools(session: Session, runId: string): Promise<ToolDefinition[]> {
  const listed: unknown[] = [];
  const cursors = new Set<string>();
  let params: Record<string, unknown> = {};
  for (let page = 1; ; page++) {
    const reply = await session.request("tools/list", params, runId);
    if (!("result" in reply) || !Array.isArray(reply.result.tools))
      throw new McpError("mcp.bad_answer", "the server does not list its tools");
    for (const tool of reply.result.tools) listed.push(tool);
    const { nextCursor } = reply.result;
    if (typeof nextCursor !== "string") break;
    if (page === MAX_PAGES || cursors.has(nextCursor))
      throw new McpError("mcp.bad_answer", "the list of tools does not end");
    cursors.add(nextCursor);
    params = { cursor: nextCursor };
  }
  const times = new Map<unknown, number>();
  for (const tool of listed) {
    const name = isObject(tool) ? tool.name : undefined;
    times.set(name, (times.get(name) ?? 0) + 1);
  }
  return listed.flatMap((tool) => {
    const definition = definitionOf(tool);
    return definition && times.get(definition.name) === 1 ? [definition] : [];
  });
}

async function contentOf(path: string): Promise<string> {
  const hash = createHash("sha512");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

/** One line for each thing below `dir`. JSON, so that no name can look like two. */
async function linesOf(dir: string, below: string): Promise<string[]> {
  const lines: string[] = [];
  for (const name of (await readdir(dir)).sort()) {
    const [path, inside] = [join(dir, name), `${below}/${name}`];
    const stat = await lstat(path);
    if (stat.isDirectory()) {
      lines.push(JSON.stringify(["directory", inside]), ...(await linesOf(path, inside)));
    } else if (stat.isSymbolicLink()) {
      lines.push(JSON.stringify(["link", inside, await readlink(path)]));
    } else if (stat.isFile()) {
      const isProgram = (stat.mode & 0o111) !== 0;
      lines.push(JSON.stringify(["file", inside, isProgram, await contentOf(path)]));
    } else {
      // Reading a pipe or a device may never end.
      throw new Error("another kind of file");
    }
  }
  return lines;
}

/**
 * The `integrity` of a local server: of everything in its directory, and of the program that runs it when that is
 * somewhere else, such as an interpreter. Libraries of the system are not part of it.
 */
export async function integrityOf(files: string, exe: string): Promise<string> {
  try {
    const lines = await linesOf(files, "");
    if (!exe.startsWith("$SELF/")) lines.push(JSON.stringify(["program", await contentOf(exe)]));
    return `sha512-${createHash("sha512").update(lines.join("\n")).digest("base64")}`;
  } catch {
    // The error would name a path.
    throw new McpError("mcp.files_changed", "the files of the server cannot be read");
  }
}
