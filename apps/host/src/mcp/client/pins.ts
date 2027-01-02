/** What a connector is pinned to: the definitions of its approved tools, and the files of a local server (C-16). */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readdir, readlink, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, sep } from "node:path";
import type { HostTool } from "../../harness/dispatch/index";
import { canonicalJson } from "../../store/index";
import { isObject, MAX_ANSWER_BYTES, McpError, type Session } from "./session";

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
/** After this no other page is read, so that slow pages do not hold a call for hours. */
const MAX_READING_MS = 60_000;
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

/**
 * Every tool that the server lists now. One that it lists twice, or that nobody could approve, is left out. The whole
 * list may be as large as one answer, because hostd searches it in one go.
 */
export async function readTools(
  session: Session,
  runId: string,
  now: () => number,
): Promise<ToolDefinition[]> {
  const began = now();
  let size = 0;
  const listed: unknown[] = [];
  const cursors = new Set<string>();
  let params: Record<string, unknown> = {};
  for (let page = 1; ; page++) {
    const reply = await session.request("tools/list", params, runId);
    if (!("result" in reply) || !Array.isArray(reply.result.tools))
      throw new McpError("mcp.bad_answer", "the server does not list its tools");
    size += Buffer.byteLength(JSON.stringify(reply.result.tools));
    if (size > MAX_ANSWER_BYTES)
      throw new McpError("mcp.bad_answer", "the list of tools is too long");
    for (const tool of reply.result.tools) listed.push(tool);
    const { nextCursor } = reply.result;
    if (typeof nextCursor !== "string") break;
    if (page === MAX_PAGES || cursors.has(nextCursor))
      throw new McpError("mcp.bad_answer", "the list of tools does not end");
    if (now() - began > MAX_READING_MS)
      throw new McpError("mcp.timeout", "the server lists its tools too slowly");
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

/** Only of a regular file: reading a pipe or a device may never end. */
async function contentOf(path: string): Promise<string> {
  if (!(await stat(path)).isFile()) throw new Error("another kind of file");
  const hash = createHash("sha512");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

/** Undefined when there is nothing. */
const realPathOf = (path: string): Promise<string | undefined> =>
  realpath(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined;
    throw error;
  });

/** One line for each thing below `dir`. JSON, so that no name can look like two. */
async function linesOf(root: string, dir: string, below: string): Promise<string[]> {
  const lines: string[] = [];
  for (const name of (await readdir(dir)).sort()) {
    const [path, inside] = [join(dir, name), `${below}/${name}`];
    const found = await lstat(path);
    if (found.isDirectory()) {
      lines.push(JSON.stringify(["directory", inside]), ...(await linesOf(root, path, inside)));
    } else if (found.isSymbolicLink()) {
      const target = await realPathOf(path);
      const isOutside =
        target !== undefined && target !== root && !target.startsWith(`${root}${sep}`);
      // What is inside has a line of its own.
      const content = isOutside ? [await contentOf(target)] : [];
      lines.push(JSON.stringify(["link", inside, await readlink(path), ...content]));
    } else {
      const isProgram = (found.mode & 0o111) !== 0;
      lines.push(JSON.stringify(["file", inside, isProgram, await contentOf(path)]));
    }
  }
  return lines;
}

/**
 * The `integrity` of a local server: of everything in its directory, and of each file outside that its command or a
 * link names, such as an interpreter. What those files load in turn, like libraries of the system, is not part of it.
 */
export async function integrityOf(files: string, command: readonly string[]): Promise<string> {
  try {
    const root = await realpath(files);
    const lines = await linesOf(root, root, "");
    for (const [i, part] of command.entries()) {
      const isProgram = i === 0 && !part.startsWith("$SELF/");
      const isFound = isAbsolute(part) && (await realPathOf(part)) !== undefined;
      if (isProgram || isFound) lines.push(JSON.stringify(["command", i, await contentOf(part)]));
    }
    return `sha512-${createHash("sha512").update(lines.join("\n")).digest("base64")}`;
  } catch {
    // The error would name a path.
    throw new McpError("mcp.files_changed", "the files of the server cannot be read");
  }
}
