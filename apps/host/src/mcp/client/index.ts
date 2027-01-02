/**
 * hostd module `mcp/client`: the host's only way to a user's MCP servers. It turns their approved tools into entries of
 * Dispatch's table, which checks every call before it gets here. Owning workstream: WS06.
 * Constraints: C-01, C-02, C-03, C-04, C-06, C-14, C-19, C-21.
 * Architecture: docs/architecture/08-integrations.md, ADR-0006 (see CONSTRAINTS.md for rules).
 */
import { createHash } from "node:crypto";
import type { Redacted } from "@hn/log";
import { type CapabilityManifest, DataClass } from "@hn/spec-schema";
import { parseToolName, validate } from "@hn/validate";
import type { Egress, Remote } from "../../egress/index";
import type { HostTool, ToolContext, ToolResult, ToolTable } from "../../harness/dispatch/index";
import { launchServer, type ServerOptions } from "../../launcher/index";
import { approvedFields } from "./fields";
import { integrityOf, pinOf, readTools, type ToolDefinition } from "./pins";
import { holdsSecret } from "./secrets";
import { HttpSession, handshake, isObject, McpError, type Session, StdioSession } from "./session";

export { integrityOf, pinOf, type ToolDefinition } from "./pins";
export { MAX_ANSWER_BYTES, McpError, type McpErrorCode } from "./session";

/**
 * A server that the user has approved. The client checks that it still is what was approved: its files before each
 * start, and its tools in each session (C-16).
 */
export interface Connector {
  readonly manifest: CapabilityManifest;
  /** One for each of `tools.approved`, by the same name. The rest is the server's text, as the user approved it. */
  readonly tools: readonly ToolDefinition[];
  /** Only for a stdio server: the absolute path of its installed files. */
  readonly files?: string;
}

export interface McpClientOptions {
  connectors: readonly Connector[];
  /** Its `mcpServers` must be `remoteServers` of the same connectors. */
  egress: Pick<Egress, "mcp">;
  launch: Pick<ServerOptions, "jail" | "dataDir" | "cgroup" | "timeoutMs">;
  /** For tests. */
  launchServer?: typeof launchServer;
  /** An error that the model saw only as a code. Log its code (C-26). */
  onFault?: (error: unknown) => void;
  /**
   * The approved tools of a connector are not what the user approved. It is not used again, and this has to last:
   * `found` is what the server has for them now, for the user to compare. One that is missing there is gone or unusable.
   * Undefined when nobody may see it, because it holds a secret. Must be done when it returns.
   */
  onSuspend?: (id: string, found: ToolDefinition[] | undefined) => void;
  /** For tests. In milliseconds. */
  now?: () => number;
}

/** The remote servers for the egress gateway, which alone knows their address and adds their token (C-03, C-21). */
export function remoteServers(connectors: readonly Connector[]): ReadonlyMap<string, Remote> {
  const remotes = new Map<string, Remote>();
  for (const { manifest } of connectors) {
    if (manifest.kind !== "mcp-http") continue;
    const [secret] = manifest.secrets;
    remotes.set(manifest.id, {
      url: manifest.url,
      ...(secret && { secretRef: secret.vault }),
    });
  }
  return remotes;
}

/** Fits the grammar and the 64 characters (C-14). A name that does not gets a short hash of the whole name. */
function toolName(server: string, tool: string): string {
  const prefix = `mcp__${server}__`;
  if (parseToolName(prefix + tool)?.tier === "mcp") return prefix + tool;
  const hash = createHash("sha256").update(tool).digest("hex").slice(0, 8);
  const room = 64 - prefix.length - hash.length - 1;
  const readable = tool
    .replace(/[^A-Za-z0-9-]+/g, "_")
    .slice(0, Math.max(room, 0))
    .replace(/^_+|_+$/g, "");
  return prefix + (readable ? `${readable}_${hash}` : hash);
}

type Secrets = Record<string, Redacted<string>>;

interface Open {
  readonly opening: Promise<Session>;
  readonly secrets: Secrets;
  /** When its tools were last read and were the approved ones. */
  readAt?: number;
  /** A reading that is under way. Calls that come together share it. */
  reading?: Promise<void> | undefined;
}

interface Server extends Connector {
  /** The most private class that it may receive (C-04). `data_out` is the class of its answers. */
  readonly clearance: DataClass;
  /** The secrets that it was given, newest last. It can repeat an old one long after a new one took its place. */
  readonly given: Redacted<string>[];
  session?: Open | undefined;
  /** Its tools have changed. Only the user can approve them, and then there is a new client for it. */
  isSuspended: boolean;
}

/** Not every server says when its tools change, and a remote one cannot always. */
const READ_AGAIN_MS = 3_600_000;
/** For one call, so that a server that always says so does not keep it waiting. */
const MAX_READINGS = 3;

const MAX_SECRETS = 10;
/** Each one is looked for in every answer, which takes hostd's time. Room for those in use and at least two before. */
const MAX_GIVEN = 3 * MAX_SECRETS;

const invalid = (detail: string) => new McpError("mcp.invalid_connector", detail);

function serverOf(connector: Connector): Server {
  const { manifest, files } = connector;
  const tools = connector.tools.map(({ name, description, inputSchema }) => ({
    name,
    description,
    input_schema: inputSchema,
  }));
  // Also that the tools are exactly those that the manifest approves.
  if (!validate("mcp-server", { manifest, tools }).ok)
    throw invalid("the manifest or a tool is not valid");
  if (pinOf(connector.tools) !== manifest.tools.pinned)
    throw invalid("the tools are not those that the manifest pins");
  const { kind, data_in, network, secrets } = manifest;
  // From the most to the least private.
  const clearance = DataClass.options.find((dataClass) => data_in.includes(dataClass));
  if (!clearance) throw invalid("it may receive nothing");
  const isOnNode = kind === "mcp-stdio" && network.allow.length === 0;
  if (clearance === "local_only" && !isOnNode)
    throw invalid("local_only data would leave the node");
  if (kind === "mcp-stdio" ? files === undefined : secrets.length > 1)
    throw invalid("a stdio server needs files, and a remote one has one token at most");
  if (secrets.length > MAX_SECRETS) throw invalid("it has too many secrets");
  if (kind === "mcp-http") {
    const { hostname, port } = new URL(manifest.url);
    if (!network.allow.includes(`${hostname}:${port || 443}`))
      throw invalid("its address is not among the hosts that the user approved");
  }
  return { ...connector, clearance, given: [], isSuspended: false };
}

type Way = Pick<McpClientOptions, "egress" | "launch" | "launchServer" | "onFault">;

/** Starts or reaches a server. A local one starts only with the files that its manifest names (C-16). */
async function openSession(
  { egress, launch, launchServer: start = launchServer, onFault }: Way,
  { manifest, files = "" }: { manifest: CapabilityManifest; files?: string | undefined },
  secrets: Secrets,
  runId: string,
): Promise<Session> {
  let session: Session;
  if (manifest.kind === "mcp-stdio") {
    const [exe = "", ...args] = manifest.command;
    if ((await integrityOf(files, manifest.command)) !== manifest.integrity)
      throw new McpError("mcp.files_changed", "the files are not the approved ones");
    const child = await start({ ...launch, exe, args, files, manifest, secrets });
    session = new StdioSession(child, (error) => onFault?.(error));
  } else {
    const mcp: Egress["mcp"] = (request, run) => egress.mcp(request, run);
    session = new HttpSession(manifest.id, mcp, manifest.limits.call_timeout_s * 1000);
  }
  try {
    await handshake(session, runId);
    return session;
  } catch (error) {
    await session.close();
    throw error;
  }
}

/**
 * Every tool that the user could approve, as the server has them now. For the install: the manifest needs its
 * `integrity` for this, and nothing looks at its `tools` yet.
 */
export async function readConnectorTools(
  options: Way,
  connector: Pick<Connector, "manifest" | "files">,
  secrets: Secrets,
  runId: string,
): Promise<ToolDefinition[]> {
  const session = await openSession(options, connector, secrets, runId);
  try {
    const tools = await readTools(session, runId, Date.now);
    if (holdsSecret(tools, Object.values(secrets)))
      throw new McpError("mcp.secret_in_answer", "the server sent its own secret back");
    return tools;
  } finally {
    await session.close();
  }
}

/** Throws when the answer has another form, because then nobody knows what is in it. */
function onlyFields(answer: Record<string, unknown>, fields: readonly string[]) {
  const { content, structuredContent } = answer;
  const left = approvedFields(
    { content: Array.isArray(content) ? content : [], structuredContent },
    fields,
  );
  if (!left) throw new McpError("mcp.other_form", "an answer does not have the approved fields");
  return { structuredContent: left };
}

/** Written by the host alone. */
const own = { dataClass: "shareable", trusted: true } as const;

export class McpClient {
  /** `mcp__<server>__<tool>` for every approved tool. Those of a connector that gets suspended leave it. */
  readonly tools: ToolTable;
  readonly #tools = new Map<string, HostTool>();
  readonly #options: McpClientOptions;
  readonly #servers = new Map<string, Server>();
  /** Servers that finish their last calls with secrets that are no longer current. */
  readonly #retired = new Set<Session>();
  #isClosed = false;

  /** Starts nothing. A server starts with the first call to it. Throws an McpError for a connector that cannot work. */
  constructor(options: McpClientOptions) {
    this.#options = options;
    const tools = this.#tools;
    for (const connector of options.connectors) {
      const server = serverOf(connector);
      const { id, data_out: dataClass, tools: approved } = server.manifest;
      if (this.#servers.has(id)) throw invalid("two servers have the same id");
      this.#servers.set(id, server);
      for (const { name: tool, description, inputSchema } of server.tools) {
        const name = toolName(id, tool);
        if (tools.has(name)) throw invalid("two tools have the same name");
        const approval = approved.approved.find((one) => one.name === tool);
        if (!approval) throw invalid("a tool is not approved");
        const { risk, fields } = approval;
        tools.set(name, {
          description,
          inputSchema,
          risk: risk ?? approved.default_risk,
          dataClass,
          run: (args, context) => this.#call(server, { name: tool, fields }, args, context),
        });
      }
    }
    this.tools = tools;
  }

  /** Stops every server. No call starts one after this. */
  async close(): Promise<void> {
    this.#isClosed = true;
    const open = [...this.#servers.values()].map(({ session }) => session?.opening);
    const close = async (session: Promise<Session> | Session | undefined) =>
      (await Promise.resolve(session).catch(() => undefined))?.close();
    await Promise.all([...open, ...this.#retired].map(close));
  }

  async #call(
    server: Server,
    { name, fields }: { name: string; fields: readonly string[] | undefined },
    args: Record<string, unknown>,
    context: ToolContext,
  ): Promise<ToolResult> {
    const { clearance, manifest } = server;
    const { data_out: dataClass } = manifest;
    // Also for a tool that only reads: its arguments can carry whatever the run has seen (C-04).
    if (DataClass.options.indexOf(context.markBefore) < DataClass.options.indexOf(clearance))
      return { ...own, status: "failed", code: "invalid_args", content: ABOVE_CLEARANCE };
    const unavailable = { ...own, status: "failed", code: "unavailable" } as const;
    let session: Session;
    try {
      session = await this.#checked(server, context);
    } catch (error) {
      this.#fault(error);
      return unavailable;
    }

    let content: Record<string, unknown> | undefined;
    let status: "ok" | "failed";
    try {
      const params = { name, arguments: args };
      const reply = await session.request("tools/call", params, context.runId);
      // The gateway may have sent a newer token than the one before the call.
      this.#remember(server, context);
      // The rest of a reply is for clients, such as `_meta`.
      if ("error" in reply) {
        content = { error: reply.error.message ?? null };
        status = "failed";
      } else {
        const { content: parts, structuredContent, isError } = reply.result;
        if (!Array.isArray(parts))
          throw new McpError("mcp.bad_answer", "the result of a tool has no content");
        content = { content: parts, ...(isObject(structuredContent) && { structuredContent }) };
        status = isError === true ? "failed" : "ok";
      }
      if (holdsSecret(content, server.given))
        throw new McpError("mcp.secret_in_answer", "the server sent its own secret back");
      if (fields) content = status === "ok" ? onlyFields(content, fields) : undefined;
    } catch (error) {
      this.#fault(error);
      const code = error instanceof McpError ? error.code : undefined;
      if (code === "mcp.unavailable" || code === "mcp.no_session") return unavailable;
      // The server may have done what was asked, so this is not `unavailable`: a model tries that again.
      return {
        status: "failed",
        code: code === "mcp.timeout" ? "timeout" : "tool_error",
        dataClass,
      };
    }
    // Never trusted: the server wrote it (C-19, C-29).
    return status === "ok"
      ? { status, content, dataClass }
      : { status, code: "tool_error", ...(content && { content }), dataClass };
  }

  /** Reads the server's secrets for this call. Dispatch then looks for them in its result too. */
  #remember({ manifest, given }: Server, { secret }: ToolContext): Secrets {
    const now: Secrets = {};
    for (const { env, vault } of manifest.secrets) {
      const value = secret(vault);
      if (!value) continue;
      now[env] = value;
      const at = given.findIndex((old) => old.reveal() === value.reveal());
      if (at >= 0) given.splice(at, 1);
      given.push(value);
    }
    given.splice(0, given.length - MAX_GIVEN);
    return now;
  }

  #current(server: Server, context: ToolContext): Secrets {
    const secrets = this.#remember(server, context);
    if (server.manifest.secrets.some(({ env }) => !secrets[env]))
      throw new McpError("mcp.unavailable", "a secret of the server is missing");
    return secrets;
  }

  /** A session whose tools are the approved ones, as far as anyone has said. */
  async #checked(server: Server, context: ToolContext): Promise<Session> {
    for (let readings = 0; ; readings++) {
      if (server.isSuspended) throw new McpError("mcp.unavailable", "the connector is suspended");
      const { open, session } = await this.#session(server, context);
      // Another session can have found the change.
      if (server.isSuspended) continue;
      const isFresh =
        open.readAt !== undefined &&
        !session.hasNewTools &&
        Math.abs(this.#now() - open.readAt) <= READ_AGAIN_MS;
      if (isFresh && !open.reading) return session;
      if (readings === MAX_READINGS)
        throw new McpError("mcp.unavailable", "the tools of the server keep changing");
      open.reading ??= this.#read(server, open, session, context.runId).finally(() => {
        open.reading = undefined;
      });
      await open.reading;
    }
  }

  /** Reads the server's tools, and suspends it when an approved one has changed (C-16). */
  async #read(server: Server, open: Open, session: Session, runId: string): Promise<void> {
    const { manifest, given } = server;
    try {
      // Before the reading: what the server says during it counts for the next one.
      session.hasNewTools = false;
      const readAt = this.#now();
      const names = new Set(server.tools.map(({ name }) => name));
      const found = (await readTools(session, runId, () => this.#now())).filter(({ name }) =>
        names.has(name),
      );
      if (pinOf(found) !== manifest.tools.pinned) {
        this.#suspend(server, holdsSecret(found, given) ? undefined : found);
        throw new McpError("mcp.tools_changed", "an approved tool has changed");
      }
      open.readAt = readAt;
    } catch (error) {
      if (server.session === open) server.session = undefined;
      this.#end(session);
      throw error;
    }
  }

  #suspend(server: Server, found: ToolDefinition[] | undefined): void {
    if (server.isSuspended) return;
    server.isSuspended = true;
    // It can be a newer one than the session that showed the change.
    server.session?.opening.then(
      (session) => this.#end(session),
      () => {},
    );
    server.session = undefined;
    for (const { name } of server.tools) this.#tools.delete(toolName(server.manifest.id, name));
    try {
      this.#options.onSuspend?.(server.manifest.id, found);
    } catch (error) {
      this.#fault(error);
    }
  }

  async #session(server: Server, context: ToolContext): Promise<{ open: Open; session: Session }> {
    let secrets = this.#current(server, context);
    // One at a time: calls that come together share it.
    while (server.session) {
      const open = server.session;
      const session = await open.opening;
      // It can have changed while this call waited.
      secrets = this.#current(server, context);
      const isCurrent = Object.entries(secrets).every(
        ([env, value]) => open.secrets[env]?.reveal() === value.reveal(),
      );
      // A process keeps the secrets that it was started with. Over HTTP the gateway sends the current one.
      if (!session.hasEnded && (isCurrent || !(session instanceof StdioSession)))
        return { open, session };
      if (server.session !== open) continue;
      server.session = undefined;
      if (session instanceof StdioSession && !session.hasEnded) this.#retire(session);
    }
    const opening = this.#open(server, secrets, context.runId);
    const open: Open = { opening, secrets };
    server.session = open;
    try {
      return { open, session: await opening };
    } catch (error) {
      server.session = undefined;
      throw error;
    }
  }

  #end(session: Session): void {
    if (session instanceof StdioSession) this.#retire(session);
    else void session.close();
  }

  #retire(session: StdioSession): void {
    this.#retired.add(session);
    session
      .retire()
      .catch((error) => this.#fault(error))
      .finally(() => this.#retired.delete(session));
  }

  async #open(server: Server, secrets: Secrets, runId: string): Promise<Session> {
    const { manifest, files } = server;
    const isOver = () => this.#isClosed || server.isSuspended;
    const over = () =>
      new McpError("mcp.unavailable", "the client is closed, or the server suspended");
    if (isOver()) throw over();
    const session = await openSession(this.#options, { manifest, files }, secrets, runId);
    if (!isOver()) return session;
    await session.close();
    throw over();
  }

  #now(): number {
    return (this.#options.now ?? Date.now)();
  }

  #fault(error: unknown): void {
    try {
      this.#options.onFault?.(error);
    } catch {
      // Nobody is left to tell.
    }
  }
}

const ABOVE_CLEARANCE = { error: "above_clearance" };
