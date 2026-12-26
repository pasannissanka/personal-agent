// A real store and routing file for the gateway tests, and one model call as a child makes it.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { redact } from "@hn/log";
import type { DataClass } from "@hn/spec-schema";
import { openStore } from "../../store/index";
import type { Egress } from "../index";

const ACTIVE = join(
  import.meta.dir,
  "../../../../../specs/fixtures/model-routing/v0/valid/active.json",
);
export const activeRouting = () => JSON.parse(readFileSync(ACTIVE, "utf8"));

const cleanup: (() => void)[] = [];
export const undoAll = () => {
  for (const undo of cleanup.splice(0).reverse()) undo();
};

export function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "hn-egress-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export async function tempStore(dir = tempDir()) {
  const platform = { databaseKey: async () => redact(new Uint8Array(32).fill(7)) };
  const store = await openStore({ path: join(dir, "node.db"), platform });
  cleanup.push(() => store.close());
  return store;
}

export function routingFile(content: unknown = activeRouting()): string {
  const file = join(tempDir(), "model-routing.json");
  writeFileSync(file, JSON.stringify(content));
  return file;
}

export interface Ask {
  run?: string;
  as?: string;
  mark?: DataClass;
  headers?: Record<string, string>;
  body?: Record<string, unknown>;
  /** Gets isPaid each time the run is asked for a turn, and each charge. */
  begun?: boolean[];
  charges?: number[];
}

export function ask(egress: Egress, call: Ask = {}): Promise<Response> {
  const { run = "run-synthetic", as = "small", mark = "shareable", begun, charges } = call;
  const headers = {
    "x-hn-run": "synthetic-handle",
    "x-hn-job": "main_agent",
    "x-hn-tier": as,
    ...call.headers,
  };
  const body = JSON.stringify(call.body ?? { messages: [{ role: "user", content: "a" }] });
  const url = "http://host.test/llm/v1/chat/completions";
  const begin = (isPaid: boolean) => {
    begun?.push(isPaid);
    return (usd: number) => void charges?.push(usd);
  };
  return egress.llm(new Request(url, { method: "POST", headers, body }), {
    run: () => ({ id: run, tier: "small", mark, begin }),
  });
}

export async function statusOf(response: Promise<Response>): Promise<number> {
  const got = await response;
  await got.text();
  return got.status;
}
