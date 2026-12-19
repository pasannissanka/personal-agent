import { describe, expect, it } from "vitest";
import { type RunCommand, runRustGen } from "./index.ts";

// Synthetic repo root; nothing is spawned, the runner is a recording fake.
const ROOT = "/repo.test/homenode";

const GEN_ARGS = [
  "run",
  "--quiet",
  "--locked",
  "-p",
  "hn-specs-gen",
  "--",
  "specs/dist",
  "crates/hn-specs/src/generated",
];

type Call = { cmd: string; args: readonly string[]; cwd: string };

function recorder(status: number | null): { run: RunCommand; calls: Call[] } {
  const calls: Call[] = [];
  const run: RunCommand = (cmd, args, opts) => {
    calls.push({ cmd, args: [...args], cwd: opts.cwd });
    return status;
  };
  return { run, calls };
}

describe("runRustGen (specs:gen -> hn-specs-gen)", () => {
  it("runs cargo once from the repo root with the write-mode args", () => {
    const { run, calls } = recorder(0);
    expect(runRustGen({ root: ROOT, check: false }, run)).toBe(0);
    expect(calls).toEqual([{ cmd: "cargo", args: GEN_ARGS, cwd: ROOT }]);
  });

  it("appends --check in check mode", () => {
    const { run, calls } = recorder(0);
    expect(runRustGen({ root: ROOT, check: true }, run)).toBe(0);
    expect(calls).toEqual([{ cmd: "cargo", args: [...GEN_ARGS, "--check"], cwd: ROOT }]);
  });

  it.each([
    [1, false],
    [1, true],
    [101, false],
  ])("propagates non-zero exit %i (check=%s) without retrying", (status, check) => {
    const { run, calls } = recorder(status);
    expect(runRustGen({ root: ROOT, check }, run)).toBe(status);
    expect(calls).toHaveLength(1);
  });

  it("fails closed when cargo could not be started (null status)", () => {
    const { run, calls } = recorder(null);
    const code = runRustGen({ root: ROOT, check: false }, run);
    expect(code).not.toBe(0);
    expect(code).toBeTypeOf("number");
    expect(calls).toHaveLength(1);
  });

  it("does not swallow a runner error (no silent skip when cargo is missing)", () => {
    // Guard so a missing export (TypeError on call) cannot satisfy toThrow vacuously.
    expect(runRustGen).toBeTypeOf("function");
    const run: RunCommand = () => {
      throw new Error("spawn cargo ENOENT");
    };
    expect(() => runRustGen({ root: ROOT, check: false }, run)).toThrow("spawn cargo ENOENT");
  });
});
