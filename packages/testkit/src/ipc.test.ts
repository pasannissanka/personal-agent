// biome-ignore-all lint/suspicious/noExplicitAny: the tests edit raw frames in ways the types forbid
import { IpcCassette } from "@hn/spec-schema";
import { describe, expect, it } from "vitest";
import { listFixtures, readFixtureJson } from "./fixtures";
import { CassetteMismatch, FakeAgent, FakeHost, type Frame, ipcCassettes, type Side } from "./ipc";

const DIR = "ipc-cassette/v1/valid";
const NAMES = listFixtures(DIR);
const load = (name: string) => IpcCassette.parse(readFixtureJson(`${DIR}/${name}.json`));
const frameAt = (c: IpcCassette, i: number) => structuredClone(c.frames[i]?.frame) as any;

/** Wires both fakes synchronously and returns the frames as they went over the wire. */
function run(hostSide: IpcCassette, agentSide = hostSide) {
  const log: { from: Side; frame: unknown }[] = [];
  const carry = (from: Side, to: () => FakeHost | FakeAgent) => (frame: Frame) => {
    log.push({ from, frame: structuredClone(frame) });
    to().receive(frame);
    // Sent frames are copies: scribbling on one afterwards must not change anything.
    for (const value of Object.values(frame)) Object.assign(value as object, { scribble: 1 });
  };
  const host: FakeHost = new FakeHost(
    hostSide,
    carry("host", () => agent),
  );
  const agent: FakeAgent = new FakeAgent(
    agentSide,
    carry("agent", () => host),
  );
  host.start();
  agent.start();
  host.finish();
  agent.finish();
  return log;
}

/** A player that has received the recorded peer frames before `index`. */
function until(Player: typeof FakeHost | typeof FakeAgent, c: IpcCassette, index: number) {
  const sent: Frame[] = [];
  const player = new Player(c, (frame) => sent.push(frame));
  const peer: Side = Player === FakeHost ? "agent" : "host";
  player.start();
  for (const [i, { from }] of c.frames.slice(0, index).entries()) {
    if (from === peer) player.receive(frameAt(c, i));
  }
  return { player, sent };
}

function thrown(act: () => void): Error {
  try {
    act();
  } catch (error) {
    expect(error).toBeInstanceOf(CassetteMismatch);
    return error as Error;
  }
  throw new Error("expected a CassetteMismatch, nothing was thrown");
}

/** The same exchange as if `side` had made other handles, ids and so on. */
function remade(c: IpcCassette, side: Side): IpcCassette {
  const swaps: [string, string][] =
    side === "host"
      ? [
          ["rh_test", "rh_real"],
          ["01JD0000000000000000000001", "01JE0000000000000000000001"],
          ["01JD0000000000000000000005", "01JE0000000000000000000005"],
          ["0123456789abcdef", "fedcba9876543210"],
        ]
      : [
          ["01JD0000000000000000000004", "01JE0000000000000000000004"],
          ["opaque run state", "other run state"],
        ];
  const copy = JSON.parse(swaps.reduce((s, [a, b]) => s.replaceAll(a, b), JSON.stringify(c)));
  const open = new Map<number, number>();
  let next = 101;
  for (const { from, frame } of copy.frames) {
    if (frame.method && frame.id !== undefined && from === side) {
      open.set(frame.id, next);
      frame.id = next++;
    } else if (!frame.method && from !== side) frame.id = open.get(frame.id);
  }
  return IpcCassette.parse(copy);
}

describe("ipcCassettes", () => {
  it("returns every valid fixture, parsed, by file name", () => {
    const expected = NAMES.map((file) => [file, load(file.replace(".json", ""))]);
    expect(ipcCassettes()).toEqual(Object.fromEntries(expected));
  });
});

describe("FakeHost against FakeAgent", () => {
  it.each(NAMES)("replays %s exactly and leaves the cassette alone", (file) => {
    const cassette = load(file.replace(".json", ""));
    const before = structuredClone(cassette);
    expect(run(cassette)).toEqual(before.frames);
    expect(cassette).toEqual(before);
  });

  it.each(["host", "agent"] as const)("binds the values that the %s makes", (side) => {
    const original = load("approval-approved");
    const other = remade(original, side);
    const log = side === "host" ? run(other, original) : run(original, other);
    expect(log).toEqual(other.frames);
  });

  it("refuses a cassette that IpcCassette refuses", () => {
    const bad = readFixtureJson<IpcCassette>("ipc-cassette/v1/invalid/unanswered-request.json");
    expect(() => new FakeHost(bad, () => {})).toThrow();
    expect(() => new FakeAgent(bad, () => {})).toThrow();
  });
});

type Case = [string, typeof FakeHost, string, number, (f: any) => unknown, string[]];
const edit = (change: (f: any) => void) => (f: any) => {
  change(f);
  return f;
};
const title = 'params.args.title: expected "Synthetic note"';
// biome-ignore format: one case per row
const MISMATCHES: Case[] = [
  ["a changed arg", FakeHost, "tool-call", 3, edit((f) => (f.params.args.title = "Changed")), [`${title}, got "Changed"`]],
  ["every difference", FakeHost, "tool-call", 3, edit((f) => (f.params.args = { extra: 1 })), [`${title}, got nothing`, "params.args.extra: expected nothing, got 1"]],
  ["another method", FakeHost, "tool-call", 3, () => frameAt(load("tool-call"), 5), ['method: expected "tool.call", got "run.usage"']],
  ["another response id", FakeHost, "tool-call", 1, edit((f) => (f.id = 99)), ["id: expected 1, got 99"]],
  ["a changed handle", FakeAgent, "run-cancel", 2, edit((f) => (f.params.handle = "rh_test-handle-0000000000009")), ["params.handle: expected"]],
  ["the old handle on resume", FakeAgent, "approval-approved", 7, edit((f) => (f.params.handle = "rh_test-handle-0000000000001")), ["params.handle: expected"]],
  ["another brief", FakeAgent, "tool-call", 0, edit((f) => (f.params.brief = "Other")), ["params.brief: expected"]],
  ["a malformed handle", FakeAgent, "tool-call", 0, edit((f) => (f.params.handle = "x")), ["params.handle"]],
  ["run.start from the agent", FakeHost, "tool-call", 1, () => frameAt(load("tool-call"), 0), []],
  ["null", FakeHost, "tool-call", 3, () => null, []],
  ["a string", FakeHost, "tool-call", 3, () => "text", []],
  ["another error code", FakeHost, "unknown-method", 3, edit((f) => (f.error.code = -32600)), ["error.code: expected -32601, got -32600"]],
  ["another hn_code", FakeHost, "unknown-method", 3, edit((f) => (f.error.hn_code = "IPC_INVALID_FRAME")), ["error.hn_code: expected"]],
];

describe("mismatches", () => {
  it.each(MISMATCHES)("throws on %s", (_, Player, name, index, make, lines) => {
    const cassette = load(name);
    const { player, sent } = until(Player, cassette, index);
    const count = sent.length;
    const error = thrown(() => player.receive(make(frameAt(cassette, index))));
    const position = `frame ${index + 1} of ${cassette.frames.length}`;
    const method = cassette.frames[index]?.frame as { method?: string };
    for (const part of [cassette.description, position, method.method ?? "", ...lines]) {
      expect(error.message).toContain(part);
    }
    expect(thrown(() => player.receive(frameAt(cassette, index)))).toBe(error);
    expect(thrown(() => player.finish())).toBe(error);
    expect(sent).toHaveLength(count);
  });

  it("lets the other error message differ", () => {
    const cassette = load("unknown-method");
    const { player, sent } = until(FakeHost, cassette, 3);
    const frame = frameAt(cassette, 3);
    frame.error.message = "No such method here";
    expect(() => player.receive(frame)).not.toThrow();
    expect(sent).toHaveLength(2);
  });

  it("does not bind keys nested inside args", () => {
    const cassette = structuredClone(load("tool-call")) as any;
    cassette.frames[3].frame.params.args = { state: "a", call_id: "b" };
    const { player } = until(FakeHost, cassette, 3);
    const frame = frameAt(cassette, 3);
    frame.params.args = { state: "c", call_id: "d" };
    const { message } = thrown(() => player.receive(frame));
    expect(message).toContain('params.args.state: expected "a", got "c"');
    expect(message).toContain('params.args.call_id: expected "b", got "d"');
  });

  it("refuses a request id that is still open", () => {
    const base = load("tool-call");
    const [start, ack, , call, result] = base.frames as any[];
    const second = (f: any) => ({ from: f.from, frame: { ...f.frame, id: 2 } });
    const twice = IpcCassette.parse({
      ...base,
      frames: [start, ack, call, second(call), result, second(result)],
    });
    const { player } = until(FakeHost, twice, 3);
    expect(thrown(() => player.receive(frameAt(twice, 2))).message).toContain("frame 4 of 6");
  });

  it("refuses a frame before start() and after the end", () => {
    const cassette = load("tool-call");
    thrown(() => new FakeHost(cassette, () => {}).receive(frameAt(cassette, 1)));
    const { player } = until(FakeHost, cassette, cassette.frames.length);
    expect(() => player.finish()).not.toThrow();
    thrown(() => player.receive(frameAt(cassette, 6)));
  });
});

describe("finish and expected", () => {
  it.each([
    [1, "frame 2 of 8", "answer to run.start"],
    [2, "frame 3 of 8", "run.usage"],
  ])("says what is missing before frame index %i", (index, position, what) => {
    const { player } = until(FakeHost, load("tool-call"), index);
    const { message } = thrown(() => player.finish());
    expect(message).toContain(position);
    expect(message).toContain(what);
  });

  it("shows the next peer frame with bound values, as a copy", () => {
    const cassette = load("approval-approved");
    const real = remade(cassette, "host");
    const player = new FakeAgent(cassette, () => {});
    player.start();
    for (const i of [0, 4, 6]) player.receive(frameAt(real, i));
    const due = player.expected as any;
    expect(due.method).toBe("run.resume");
    expect(due.params.run_id).toBe("01JE0000000000000000000001");
    expect(due.params.approval_id).toBe("01JE0000000000000000000005");
    due.params.run_id = "changed";
    expect((player.expected as any).params.run_id).toBe("01JE0000000000000000000001");
    expect(() => player.receive(frameAt(real, 7))).not.toThrow();
  });

  it("expects nothing once the cassette is over", () => {
    const cassette = load("tool-call");
    const { player } = until(FakeHost, cassette, 1);
    expect(player.expected).toEqual(frameAt(cassette, 1));
    expect(until(FakeHost, cassette, cassette.frames.length).player.expected).toBeUndefined();
  });
});
