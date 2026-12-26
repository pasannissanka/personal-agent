/** Model providers come from the host's own file, which holds a vault reference and never a key (C-03, C-21). */
import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { redact } from "@hn/log";
import { certificate } from "./__fixtures__/certificate";
import {
  type Ask,
  ask,
  routingFile,
  statusOf,
  tempDir,
  tempStore,
  undoAll,
} from "./__fixtures__/gateway";
import { remoteDial } from "./dial";
import * as entry from "./index";

afterEach(undoAll);

const KEY = "synthetic-provider-key";
const REF = "provider/example-cloud";
const GOOD = { url: "https://api.example.com/v1", secretRef: REF };
const CANARY = "zzcanary";

function fileOf(content: unknown): string {
  const file = join(tempDir(), "model-providers.json");
  writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
  return file;
}

describe("loadProviders", () => {
  it("gives no providers without a file", () => {
    expect([...entry.loadProviders(join(tempDir(), "model-providers.json"))]).toEqual([]);
  });

  it("C-21 gives each provider its address and vault reference, as written", () => {
    const written = {
      "example-cloud": GOOD,
      ["n".repeat(64)]: {
        url: "https://api.example.com",
        secretRef: `provider/${"a".repeat(119)}`,
      },
      other: { url: "https://api.example.test:8443/v1/", secretRef: "provider/a_b-1" },
    };
    expect(Object.fromEntries(entry.loadProviders(fileOf(written)))).toEqual(written);
  });

  const url = (value: string) => ({ url: value, secretRef: REF });
  const ref = (value: unknown) => ({ url: `https://${CANARY}.example.com/v1`, secretRef: value });
  const beside = (bad: unknown, name = "bad") => ({ "example-cloud": GOOD, [name]: bad });
  it.each<[string, unknown]>([
    ["not JSON", `{ ${CANARY}`],
    ["an array", [GOOD]],
    ["null", "null"],
    ["a string", JSON.stringify(CANARY)],
    ["an entry that is no object", beside(CANARY)],
    ["a null entry", beside(null)],
    ["no url", beside({ secretRef: REF })],
    ["no secretRef", beside({ url: GOOD.url })],
    ["a field key", beside({ ...GOOD, key: CANARY })],
    ["a field apiKey", beside({ ...GOOD, apiKey: CANARY })],
    ["an empty name", beside(GOOD, "")],
    ["a name of 65", beside(GOOD, CANARY.padEnd(65, "a"))],
    ["a pasted key", beside(ref(`sk-${CANARY}`))],
    ["a connector's ref", beside(ref("notion/oauth"))],
    ["an empty ref", beside(ref("provider/"))],
    ["a ref with a capital", beside(ref("provider/Example"))],
    ["a ref with a slash", beside(ref("provider/a/b"))],
    ["a ref of 129", beside(ref(`provider/${"a".repeat(120)}`))],
    ["a ref that is no string", beside(ref(1))],
    ...[
      `http://${CANARY}.example.com/v1`,
      "not an address",
      "https://127.0.0.1/v1",
      "https://8.8.8.8/v1",
      "https://[2606:4700::1111]/v1",
      `https://${CANARY}:synthetic@api.example.com/v1`,
      "https://@api.example.com/v1",
      `https://api.example.com/v1?key=${CANARY}`,
      "https://api.example.com/v1?",
      `https://api.example.com/v1#${CANARY}`,
      "https://api.example.com/v1#",
      "https://API.example.com/v1",
      "https://api.example.com:443/v1",
      "https://api.example.com/a/../v1",
      "https:\\\\api.example.com",
      " https://api.example.com/v1",
    ].map((bad): [string, unknown] => [`the url ${bad}`, beside(url(bad))]),
  ])("C-21 refuses the whole file for %s", (_, content) => {
    refused(fileOf(content));
  });

  it("refuses a file that cannot be read", () => {
    const file = join(tempDir(), "model-providers.json");
    mkdirSync(file);
    refused(file);
  });

  function refused(file: string) {
    let error: unknown;
    try {
      entry.loadProviders(file);
    } catch (thrown) {
      error = thrown;
    }
    expect(error).toBeInstanceOf(entry.EgressError);
    expect(error).toMatchObject({ code: "egress.bad_providers" });
    expect(String(error)).not.toMatch(/zzcanary|example\.com/);
  }
});

/** The gateway with the providers of a real file, and a dial that keeps what would leave. */
async function gateway(written: unknown = { "example-cloud": GOOD }) {
  const file = fileOf(written);
  const providers = entry.loadProviders(file);
  const store = await tempStore();
  const dialled: entry.Outbound[] = [];
  const asked: string[] = [];
  const faults: unknown[] = [];
  const egress = new entry.Egress({
    store,
    routingFile: routingFile(),
    providers,
    mcpServers: new Map(),
    secret: (name) => {
      asked.push(name);
      return redact(name === REF ? KEY : "synthetic-other-key");
    },
    now: Date.now,
    onFault: (error) => faults.push(error),
    dialRemote: async (out) => {
      dialled.push(out);
      return Response.json({ ok: 1 });
    },
  });
  const rows = () => store.all("SELECT * FROM egress_log");
  return { egress, file, dialled, asked, faults, rows };
}

describe("a provider from the file", () => {
  it("C-21 gets its own key in the authorization header, and the key is nowhere else", async () => {
    const other = { url: "https://api.example.test/v1", secretRef: "provider/other" };
    const node = await gateway({ other, "example-cloud": GOOD });
    expect(await statusOf(ask(node.egress))).toBe(200);
    expect(node.asked).toEqual([REF]);
    expect(node.dialled.map((out) => out.url.href)).toEqual([`${GOOD.url}/chat/completions`]);
    const { authorization, ...rest } = node.dialled[0]?.headers ?? {};
    expect(authorization).toBe(`Bearer ${KEY}`);
    const elsewhere = [rest, new TextDecoder().decode(node.dialled[0]?.body), node.rows()];
    expect(JSON.stringify([elsewhere, node.faults])).not.toContain(KEY);
    expect(readFileSync(node.file, "utf8")).not.toContain(KEY);
  });

  const elsewhere = "https://elsewhere.example.test/v1";
  const messages = [{ role: "user", content: "a" }];
  it.each<[string, Ask]>([
    ["a header x-hn-provider", { headers: { "x-hn-provider": "other" } }],
    ["a header host", { headers: { host: "elsewhere.example.test" } }],
    ["a header authorization", { headers: { authorization: "Bearer synthetic-caller" } }],
    ["a body field base_url", { body: { messages, base_url: elsewhere } }],
    ["a body field provider", { body: { messages, provider: "other", url: elsewhere } }],
  ])("C-03 is not renamed or moved by %s", async (_, call) => {
    const node = await gateway();
    expect(await statusOf(ask(node.egress, call))).toBe(200);
    expect(node.dialled[0]?.url.href).toBe(`${GOOD.url}/chat/completions`);
    expect(node.dialled[0]?.headers.authorization).toBe(`Bearer ${KEY}`);
    const body = JSON.parse(new TextDecoder().decode(node.dialled[0]?.body));
    expect(body).toEqual({ model: "example-small", messages });
  });

  it.each(["small", "large"])("C-04 gets nothing of a local_only run on %s", async (as) => {
    const node = await gateway();
    expect(await statusOf(ask(node.egress, { as, mark: "local_only" }))).toBe(403);
    expect([node.dialled, node.asked, node.rows()]).toEqual([[], [], []]);
  });

  it("C-03 C-21 is called over TLS with the key, the bare model name and a recorded cost", async () => {
    const tls = certificate("api.example.com");
    const seen: unknown[] = [];
    const server = createServer(tls, async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const { model } = JSON.parse(Buffer.concat(chunks).toString());
      seen.push([req.url, req.headers.authorization, model]);
      res.end(JSON.stringify({ usage: { prompt_tokens: 1000, completion_tokens: 500 } }));
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    try {
      const url = `https://api.example.com:${(server.address() as AddressInfo).port}/v1`;
      const store = await tempStore();
      const egress = new entry.Egress({
        store,
        routingFile: routingFile(),
        providers: entry.loadProviders(fileOf({ "example-cloud": { url, secretRef: REF } })),
        mcpServers: new Map(),
        secret: () => redact(KEY),
        now: Date.now,
        dialRemote: remoteDial({
          resolve: async () => [{ address: "127.0.0.1", family: 4 }],
          isAllowed: (address) => address === "127.0.0.1",
          ca: tls.cert,
        }),
      });
      expect(await statusOf(ask(egress))).toBe(200);
      expect(seen).toEqual([["/v1/chat/completions", `Bearer ${KEY}`, "example-small"]]);
      expect(store.get("SELECT cost FROM egress_log")?.cost).toBeCloseTo(0.0015, 12);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});
