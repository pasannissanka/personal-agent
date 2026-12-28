import { randomBytes } from "node:crypto";
import type { Duplex } from "node:stream";
import {
  AGENT_TO_HOST_METHODS,
  type IpcAgentEvent,
  type IpcAgentRequest,
  type IpcResponse,
} from "@hn/spec-schema";
import { validate } from "@hn/validate";
import type { CallingRun } from "../../egress/index";
import { isGranted } from "../permissions/scope";
import { checkAnswer, outputSchemaOf } from "./answer";
import { BAD_ARGS, type CallParams, callTool } from "./call";
import { type Context, contextFor, jobOf, tierOf } from "./context";
import { type Definition, definitionOf } from "./definition";
import { passOn, STOPPED } from "./models";
import { halt, isMorePrivate, isRunning, type Run, type Runs, recordOf, stopCalls } from "./runs";
import {
  type AgentConnection,
  type CallResult,
  DispatchError,
  type DispatchOptions,
  MAX_CALL_BYTES,
  MAX_FRAME_BYTES,
  MAX_MODEL_CALLS,
  type Over,
  type Resume,
  type RunRequest,
} from "./types";

const MAX_OPEN_REQUESTS = 64;
/** When agentd stops reading, answers pile up in hostd. */
const MAX_UNREAD_BYTES = 4 * MAX_FRAME_BYTES;
const NEWLINE = 0x0a;

/** Fixed texts: nothing from a frame goes back in an error (C-26). */
const ERRORS = {
  IPC_PARSE_ERROR: [-32700, "Parse error"],
  IPC_INVALID_REQUEST: [-32600, "Invalid request"],
  IPC_UNKNOWN_METHOD: [-32601, "Method not found"],
  IPC_INVALID_PARAMS: [-32602, "Invalid params"],
  IPC_INTERNAL: [-32603, "Internal error"],
  IPC_BUSY: [-32000, "Too many open requests"],
} as const;

type Handled = Exclude<CallResult, { status: "ok" | "interrupted" | "failed" }>;
interface Waiting {
  resolve: () => void;
  reject: (error: DispatchError) => void;
}

const closed = () => new DispatchError("dispatch.closed", "agentd is gone");
const unknownRun = () => new DispatchError("dispatch.unknown_run", "this agentd has no such run");
const ACK = { status: "ack" } as const;
const EXPIRED: Handled = { status: "denied", code: "handle_expired" };
const answered = (http_status: number) => ({ status: "answered", http_status }) as const;

type ModelCall = Extract<IpcAgentRequest, { method: "model.call" }>["params"];
type Finish = Extract<IpcAgentRequest, { method: "run.finish" }>["params"];
type ModelCancel = Extract<IpcAgentEvent, { method: "model.cancel" }>["params"];

export class Connection implements AgentConnection {
  readonly #options: DispatchOptions;
  readonly #runs: Runs;
  readonly #socket: Duplex;
  /** Every handle that this agentd ever got. Another agentd's handle is not among them, so it is just unknown (C-09). */
  readonly #handles = new Map<string, Run>();
  /** Our requests that agentd has not answered, and the ids of its requests that we have not. */
  readonly #sent = new Map<number, Waiting>();
  readonly #received = new Set<number>();
  /** The open model calls by the id that agentd gave them. */
  readonly #modelCalls = new Map<string, { handle: string; stop: AbortController }>();
  readonly #leave: () => void;
  #lastId = 0;
  #closed = false;
  /** The start of a line whose end has not arrived. */
  #buffer = Buffer.alloc(0);
  #size = 0;

  constructor(options: DispatchOptions, runs: Runs, socket: Duplex) {
    this.#options = options;
    this.#runs = runs;
    this.#socket = socket;
    this.#leave = runs.enter(this);
    const close = () => this.close();
    socket.on("data", (chunk: Buffer) => this.#read(chunk));
    socket.on("end", close);
    socket.on("close", close);
    socket.on("error", close);
    // One that is closed already tells nobody.
    if (socket.destroyed) this.close();
  }

  async start(request: RunRequest): Promise<string> {
    if (this.#closed) throw closed();
    const definition = this.#define(request.agent);
    const run = this.#runs.add(request, definition, this);
    await this.#launch(run, definition, request);
    return run.id;
  }

  /** What a new run needs before anything is stored of it. */
  #define(agent: string): Definition {
    const definition = definitionOf(this.#options.registry, agent);
    if (!definition) throw new DispatchError("dispatch.unknown_agent", "it has no definition");
    this.#needRouting();
    return definition;
  }

  /** agentd refuses a draft too, but only after the start or the resume is stored (C-27). */
  #needRouting(): void {
    if (this.#options.egress.routing?.status === "active") return;
    throw new DispatchError("dispatch.invalid_request", "there is no active routing");
  }

  /** Waits for a subagent, however long it is paused. It ends at the latest with its parent. */
  async #spawn(request: RunRequest): Promise<Over> {
    const { promise, resolve } = Promise.withResolvers<Over>();
    const definition = this.#define(request.agent);
    // hostd could not check its answer (ADR-0049).
    if (definition.output === "unknown") {
      throw new DispatchError("dispatch.unknown_agent", "its outputSchema does not exist");
    }
    const run = this.#runs.add(request, definition, this, resolve);
    this.#launch(run, definition, request).catch((error: unknown) => {
      if (!(error instanceof DispatchError)) this.#options.onFault?.(error);
      // Its handle was good before agentd refused it, so it can have read something. The end says what (C-04, C-19).
      if (run.owner === this) this.#runs.end(run, { by: "host" });
    });
    return promise;
  }

  async #launch(
    run: Run,
    definition: Definition,
    { brief, briefClass, briefTrusted }: RunRequest,
  ): Promise<void> {
    // A run that has read nothing untrusted writes a clean brief for its subagent (C-29, ADR-0044).
    const brief_trusted = run.parent ? !run.parent.untrusted : briefTrusted === true;
    let context: Context;
    try {
      // First, because they can raise the mark that is stored.
      this.#runs.share(run);
      context = contextFor(run, this.#options);
      this.#runs.share(run);
      this.#options.onStart(recordOf(run), brief, {
        briefClass,
        ...(briefTrusted && { briefTrusted }),
      });
    } catch (e) {
      this.#runs.end(run, { by: "host" });
      throw e;
    }
    const params = this.#attach(run, definition, context);
    try {
      await this.#request("run.start", { ...params, brief, brief_trusted });
    } catch (e) {
      // It can have been paused in the meantime, and then even run elsewhere (C-09).
      const isOurs = run.handle === params.handle && run.state !== "paused";
      if (isOurs) this.#runs.end(run, { by: "host" });
      throw e;
    }
  }

  async resume(runId: string, resume: Resume): Promise<void> {
    if (this.#closed) throw closed();
    const run = this.#runs.get(runId);
    if (run.state !== "paused") {
      throw new DispatchError("dispatch.not_paused", "only a paused run can be resumed");
    }
    // A parent that waits for this run can be paused itself. One that runs elsewhere would never get the result.
    if (run.parent?.state === "running" && run.parent.owner !== this) throw unknownRun();
    const definition = definitionOf(this.#options.registry, run.agent);
    if (definition?.hash !== run.definition) {
      this.#runs.end(run, { by: "host" });
      throw new DispatchError("dispatch.agent_changed", "the run started with another definition");
    }
    this.#needRouting();
    const { mark, untrusted } = run;
    // The notes and the agents can have changed since the run started.
    this.#runs.share(run);
    const context = contextFor(run, this.#options);
    this.#runs.share(run);
    if (run.mark !== mark || run.untrusted !== untrusted) this.#runs.changed(run);
    // It ends when the mark cannot be stored.
    if (run.state !== "paused") throw unknownRun();
    this.#options.onResume(run.id, resume.approvalId);
    const params = this.#attach(run, definition, context);
    try {
      await this.#request("run.resume", {
        ...params,
        approval_id: resume.approvalId,
        call_hash: resume.callHash,
        decision: resume.decision,
        state: resume.state,
      });
    } catch (e) {
      this.#detach(run, params.handle, resume.approvalId);
      throw e;
    }
  }

  /** agentd did not take the run back, so it still waits, unless it runs elsewhere by now (C-09). */
  #detach(run: Run, handle: string, approvalId: string): void {
    if (run.state !== "running" || run.handle !== handle) return;
    // First, so that what is stored of the run holds what they cost.
    stopCalls(run);
    if (!isRunning(run)) return;
    try {
      this.#options.onReturn(run.id, approvalId);
    } catch (error) {
      this.#options.onFault?.(error);
      this.#runs.end(run, { by: "host" });
      return;
    }
    halt(run, "paused");
    run.handle = undefined;
  }

  async cancel(runId: string, reason: "user" | "budget" | "expired" | "shutdown"): Promise<void> {
    if (this.#closed) throw closed();
    const run = this.#runs.get(runId);
    if (run.owner !== this || run.state === "paused") throw unknownRun();
    this.#runs.cancel(run);
    await this.#request("run.cancel", { handle: run.handle, reason });
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#socket.destroy();
    this.#buffer = Buffer.alloc(0);
    for (const { reject } of this.#sent.values()) reject(closed());
    this.#sent.clear();
    for (const run of this.#runs.ownedBy(this)) {
      if (run.state === "paused") run.owner = undefined;
      else this.#runs.end(run, { by: "host" });
    }
    this.#leave();
  }

  /** Tells agentd that a run is over. */
  expired(run: Run): void {
    const params = { handle: run.handle, run_id: run.id };
    if (run.handle) this.#send({ method: "run.expired", params });
  }

  /** A fresh handle for a run; the one it had is dead. Returns what agentd must know about the run. */
  #attach(run: Run, { instructions, output }: Definition, context: Context) {
    const handle = `rh_${randomBytes(32).toString("base64url")}`;
    run.handle = handle;
    run.owner = this;
    run.state = "running";
    // The main agent talks to the user, so its answer may be plain text (ADR-0049).
    run.output = run.parent && output !== "unknown" ? output : undefined;
    this.#handles.set(handle, run);
    return {
      handle,
      run_id: run.id,
      agent: run.agent,
      ...context,
      instructions,
      ...(run.started && { started: run.started }),
      ...(run.output && { output_schema: outputSchemaOf(run.output) }),
      job: jobOf(run),
      tier: run.tier,
      max_turns: run.scope.maxTurns,
      // Only for the model. A call outside the scope is denied, whatever agentd makes of this (C-10).
      tools: [...this.#options.tools]
        .filter(([name]) => isGranted(run.scope, name))
        .map(([name, { description, inputSchema }]) => ({
          name,
          description,
          input_schema: inputSchema,
        })),
      routing: this.#options.egress.routing,
      ...(run.parent && { parent_run_id: run.parent.id }),
    };
  }

  #find(handle: string): Run | Handled {
    const run = this.#handles.get(handle);
    if (!run) return { status: "denied", code: "handle_invalid" };
    return run.handle === handle && run.state !== "ended" ? run : EXPIRED;
  }

  #request(method: string, params: object): Promise<void> {
    const id = ++this.#lastId;
    if (!validate("ipc-host-request", { jsonrpc: "2.0", id, method, params }).ok) {
      throw new DispatchError("dispatch.invalid_request", "agentd would not understand this");
    }
    return new Promise((resolve, reject) => {
      this.#sent.set(id, { resolve, reject });
      this.#send({ id, method, params });
    });
  }

  #send(frame: object): void {
    if (this.#closed) return;
    this.#socket.write(`${JSON.stringify({ jsonrpc: "2.0", ...frame })}\n`);
    if (this.#socket.writableLength > MAX_UNREAD_BYTES) this.close();
  }

  #sendError(id: number | null, hn_code: keyof typeof ERRORS): void {
    const [code, message] = ERRORS[hn_code];
    this.#send({ id, error: { code, message, hn_code } });
  }

  #read(chunk: Buffer): void {
    let rest = chunk;
    while (!this.#closed) {
      const end = rest.indexOf(NEWLINE);
      const part = end < 0 ? rest : rest.subarray(0, end);
      // Counted before anything is parsed. What follows a line that is too long makes no sense either.
      if (this.#size + part.length > MAX_FRAME_BYTES) {
        this.close();
        return;
      }
      this.#append(part);
      if (end < 0) return;
      const line = this.#buffer.subarray(0, this.#size);
      this.#buffer = Buffer.alloc(0);
      this.#size = 0;
      this.#receive(line);
      rest = rest.subarray(end + 1);
    }
  }

  /** Doubles the buffer when it is full, so that many small chunks stay cheap. */
  #append(part: Buffer): void {
    const size = this.#size + part.length;
    if (size > this.#buffer.length) {
      const larger = Buffer.alloc(Math.max(size, 2 * this.#buffer.length));
      this.#buffer.copy(larger, 0, 0, this.#size);
      this.#buffer = larger;
    }
    part.copy(this.#buffer, this.#size);
    this.#size = size;
  }

  #receive(line: Buffer): void {
    let frame: unknown;
    try {
      frame = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(line));
    } catch {
      this.#sendError(null, "IPC_PARSE_ERROR");
      return;
    }
    const isObject = typeof frame === "object" && frame !== null && !Array.isArray(frame);
    const { id: claimed, method } = (isObject ? frame : {}) as Record<string, unknown>;
    if (isObject && method === undefined) {
      this.#settle(frame as object);
      return;
    }
    const id =
      Number.isSafeInteger(claimed) && (claimed as number) >= 0 ? (claimed as number) : null;
    if (id !== null && this.#received.has(id)) {
      // Not with the id: agentd would take the error for the answer that it still waits for.
      this.#sendError(null, "IPC_INVALID_REQUEST");
    } else if (typeof method !== "string") {
      this.#sendError(id, "IPC_INVALID_REQUEST");
    } else if (!AGENT_TO_HOST_METHODS.includes(method)) {
      this.#sendError(id, "IPC_UNKNOWN_METHOD");
    } else if (claimed === undefined) {
      const event = validate("ipc-agent-event", frame);
      if (event.ok) this.#hear(event.value as IpcAgentEvent);
      else this.#sendError(null, "IPC_INVALID_PARAMS");
    } else {
      const request = validate("ipc-agent-request", frame);
      if (!request.ok || id === null) this.#sendError(id, "IPC_INVALID_PARAMS");
      else if (this.#isRepeated(request.value as IpcAgentRequest)) {
        this.#sendError(id, "IPC_INVALID_PARAMS");
      } else if (this.#received.size >= MAX_OPEN_REQUESTS) this.#sendError(id, "IPC_BUSY");
      else this.#answer(id, request.value as IpcAgentRequest, line.length);
    }
  }

  /** A model call whose id is still in use: agentd could not tell the pieces of the two apart. */
  #isRepeated({ method, params }: IpcAgentRequest): boolean {
    return method === "model.call" && this.#modelCalls.has(params.call_id);
  }

  #hear({ method, params }: IpcAgentEvent): void {
    // Nothing depends on what agentd says it used: the gateway counts (ADR-0045).
    if (method === "model.cancel") this.#cancelModel(params);
  }

  #answer(id: number, request: IpcAgentRequest, bytes: number): void {
    this.#received.add(id);
    this.#handle(request, bytes).then(
      (result) => {
        this.#received.delete(id);
        this.#send({ id, result });
      },
      (error: unknown) => {
        this.#received.delete(id);
        this.#sendError(id, "IPC_INTERNAL");
        this.#options.onFault?.(error);
      },
    );
  }

  async #handle(
    { method, params }: IpcAgentRequest,
    bytes: number,
  ): Promise<IpcResponse["result"]> {
    const run = this.#find(params.handle);
    if ("status" in run) return run;
    if (method === "tool.call") return bytes > MAX_CALL_BYTES ? BAD_ARGS : this.call(params);
    if (method === "run.finish") return this.#finish(run, params, bytes);
    if (run.state !== "running") return EXPIRED;
    if (method === "model.call") return this.#callModel(run, params);
    // First, so that what is stored of the run holds what they cost.
    stopCalls(run);
    if (!isRunning(run)) return EXPIRED;
    this.#options.onPause(run.id, params.state);
    halt(run, "paused");
    return ACK;
  }

  /**
   * The run is over, unless its answer has not the form that its definition asks for: then it may try once more
   * (ADR-0049). Only a checked answer goes any further, and it stays untrusted (C-19).
   */
  #finish(run: Run, params: Finish, bytes: number): IpcResponse["result"] {
    const { handle: _, proposal: __, summary, ...end } = params;
    if (!run.output || end.outcome === "failed") {
      // A text that comes with the failure would be an answer that nobody checked.
      const text = !run.output && summary !== undefined && { summary };
      this.#runs.end(run, { by: "agent", ...end, ...text });
      return ACK;
    }
    const checked = checkAnswer(run.output, params, bytes);
    if (checked.ok) {
      const { answer } = checked;
      const text = String(answer.summary ?? answer.text);
      this.#runs.end(run, { by: "agent", outcome: "completed", summary: text, proposal: answer });
      return ACK;
    }
    if (isRunning(run) && !run.wasRefused) {
      run.wasRefused = true;
      const { errors } = checked;
      return { status: "failed", code: "invalid_args", content: { errors }, taint: run.mark };
    }
    this.#runs.end(run, { by: "agent", outcome: "failed", error_code: "ANSWER_INVALID" });
    return ACK;
  }

  /** Hands the call to the gateway, and its answer to agentd in pieces (ADR-0042). */
  async #callModel(run: Run, { handle, call_id, job, tier, body }: ModelCall) {
    if (this.#modelCalls.size >= MAX_MODEL_CALLS) return answered(429);
    const stop = new AbortController();
    this.#modelCalls.set(call_id, { handle, stop });
    run.modelCalls.add(stop);
    try {
      const request = new Request("http://hn-host/llm/v1/chat/completions", {
        method: "POST",
        headers: { "x-hn-run": handle, "x-hn-job": job, "x-hn-tier": tier },
        body,
        signal: stop.signal,
      });
      const response = await this.#options.egress.llm(request, {
        run: (h) => this.#running(h, job),
      });
      const status = await passOn(response, stop.signal, (data) => {
        this.#send({ method: "model.chunk", params: { handle, call_id, data } });
        return this.#drained(stop.signal);
      });
      return answered(status);
    } catch (error) {
      if (stop.signal.aborted) return answered(STOPPED);
      throw error;
    } finally {
      this.#modelCalls.delete(call_id);
      run.modelCalls.delete(stop);
    }
  }

  /** The run as the gateway may see it, and only while it may call (C-04, C-09, C-10). */
  #running(handle: string, job: string): CallingRun | undefined {
    const run = this.#find(handle);
    if ("status" in run || run.state !== "running") return undefined;
    const { id, mark } = run;
    const { routing } = this.#options.egress;
    let { tier } = run;
    if (routing?.jobs[job]?.tier === "inherit") {
      // Such a job, as compaction, goes where the run's own calls go, and with nothing that they may not take (C-04).
      const limit = routing.jobs[jobOf(run)]?.maxDataClass;
      if (limit && isMorePrivate(mark, limit)) return undefined;
      tier = tierOf(run, routing);
    }
    return { id, tier, mark, begin: (isPaid) => this.#runs.begin(run, isPaid) };
  }

  #cancelModel({ handle, call_id }: ModelCancel): void {
    const call = this.#modelCalls.get(call_id);
    if (call?.handle === handle) call.stop.abort();
  }

  /** Resolves when the socket takes more, or nobody waits for it any more. */
  async #drained(signal: AbortSignal): Promise<void> {
    if (signal.aborted || !this.#socket.writableNeedDrain) return;
    await new Promise<void>((resolve) => {
      const done = () => {
        this.#socket.off("drain", done);
        signal.removeEventListener("abort", done);
        resolve();
      };
      this.#socket.on("drain", done);
      signal.addEventListener("abort", done);
    });
  }

  async call({ handle, ...params }: CallParams & { handle: string }): Promise<CallResult> {
    const run = this.#find(handle);
    if ("status" in run) return run;
    if (run.state !== "running") return EXPIRED;
    const result = await callTool(this.#options, run, params, {
      onSeen: () => this.#runs.changed(run),
      isKin: (runId) => this.#runs.isKin(run, runId),
      spawn: (request) => this.#spawn({ ...request, parentId: run.id }),
    });
    this.#runs.share(run);
    return result;
  }

  /** An answer from agentd. It decides nothing, so it can only say yes or that it failed. */
  #settle(frame: object): void {
    const response = validate("ipc-response", frame);
    const isAck = response.ok && (response.value as IpcResponse).result.status === "ack";
    const isError = validate("ipc-error", frame).ok;
    const { id } = frame as { id: number };
    const waiting = this.#sent.get(id);
    if (!waiting || !(isAck || isError)) {
      this.close();
      return;
    }
    this.#sent.delete(id);
    if (isAck) waiting.resolve();
    else waiting.reject(new DispatchError("dispatch.refused", "agentd answered with an error"));
  }
}
