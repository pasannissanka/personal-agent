import { afterEach, describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Keychain,
  loadNodeKeys,
  type NodeKeyOptions,
  type NodeKeys,
  osKeychain,
  VaultError,
} from "./index";

// Built at run time, so a quoted source line cannot put them in an error.
const CANARY = `zzcanary${"q".repeat(8)}`;
const HEX = "5a".repeat(32);
const OTHER = "c3".repeat(32);
const HEX64 = /^[0-9a-f]{64}$/;
const WIN = process.platform === "win32"; // Windows has no POSIX modes: those tests skip there.
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
function tempDb() {
  const dir = fs.mkdtempSync(join(tmpdir(), "hn-node-key-"));
  dirs.push(dir);
  return { dir, path: join(dir, "node.db") };
}
const put = (path: string, text: string, mode = 0o600) => {
  fs.writeFileSync(path, text);
  fs.chmodSync(path, mode);
};
const files = (dir: string) =>
  fs.readdirSync(dir).map((f) => [f, fs.readFileSync(join(dir, f), "hex")]);
function fake(over: Partial<Keychain> = {}) {
  const items = new Map<string, string>();
  const keychain: Keychain = {
    get: async (name) => items.get(name) ?? null,
    set: async (name, value) => void items.set(name, value),
    ...over,
  };
  return { keychain, items };
}
const throws = async () => {
  throw new Error(CANARY);
};
const load = (path: string, keychain: Keychain, over: Partial<NodeKeyOptions> = {}) =>
  loadNodeKeys({ databasePath: path, keychain, credentials: [], ...over });
const derived = async (k: NodeKeys) =>
  [await k.databaseKey(), await k.vaultKey()].map((r) => Buffer.from(r.reveal()).toString("hex"));
/** What a node derives from `hex`. */
async function from(hex: string) {
  const { path } = tempDb();
  put(`${path}.key`, hex);
  return derived(await load(path, fake().keychain));
}
async function refused(run: () => Promise<unknown>, code: string, ...hidden: string[]) {
  const e = await run().then(
    () => undefined,
    (error: unknown) => error,
  );
  expect(e).toBeInstanceOf(VaultError);
  const error = e as VaultError;
  expect(error.code as string).toBe(code);
  const text = [error.message, error.stack, JSON.stringify(e), String(error.cause), Bun.inspect(e)];
  for (const secret of hidden) expect(text.join("\n")).not.toContain(secret);
}

describe("node key", () => {
  test("C-01 a new node gets one random key; the derived keys differ and are stable", async () => {
    const { dir, path } = tempDb();
    const { keychain, items } = fake();
    const first = await load(path, keychain);
    const [[name, raw]] = [...items] as [[string, string]];
    const keys = await derived(first);
    expect(first.source).toBe("keychain");
    for (const hex of [raw, ...keys]) expect(hex).toMatch(HEX64);
    expect(new Set([raw, ...keys]).size).toBe(3);
    // The file names the entry and does not hold the key.
    expect(files(dir)).toEqual([["node.db.key", Buffer.from(`keychain:${name}`).toString("hex")]]);
    fs.writeFileSync(path, "data");
    expect(await derived(await load(path, keychain))).toEqual(keys);
    expect(items.size).toBe(1);
    // A second database of the same user gets its own key.
    expect(await derived(await load(tempDb().path, keychain))).not.toEqual(keys);
    expect(items.size).toBe(2);
  });

  test("C-01 of two first starts, the later one uses the key of the earlier one", async () => {
    const { dir, path } = tempDb();
    const shared = fake();
    let early: NodeKeys | undefined;
    // The other process finds no key, starts, and creates the database while this one waits for the keychain.
    const slow: Keychain = {
      ...shared.keychain,
      set: async (name, value) => {
        early = await load(path, shared.keychain);
        fs.writeFileSync(path, "data");
        await shared.keychain.set(name, value);
      },
    };
    const late = await load(path, slow);
    expect(await derived(late)).toEqual(await derived(early as NodeKeys));
    expect(await derived(await load(path, shared.keychain))).toEqual(await derived(late));
    // The entry of the later one is left over: deleting entries could hit one in use.
    expect(shared.items.size).toBe(2);
    expect(fs.readdirSync(dir).sort()).toEqual(["node.db", "node.db.key"]);
  });

  test.each(["keychain", "file"] as const)("C-01 many first starts agree (%s)", async (newKey) => {
    const { path } = tempDb();
    const { keychain } = fake();
    const starts = Array.from({ length: 8 }, () => load(path, keychain, { newKey }));
    const keys = await Promise.all((await Promise.all(starts)).map(derived));
    expect(new Set(keys.map(String)).size).toBe(1);
  });

  test.each(["keychain", "file"] as const)(
    "C-01 a key file that was created although an error says otherwise keeps its key (%s)",
    async (newKey) => {
      const fail = (code: string) => {
        throw Object.assign(new Error(CANARY), { code });
      };
      const link = fs.linkSync;
      const faults = [
        // A virus scanner can hold the draft.
        () => spyOn(fs, "rmSync").mockImplementation(() => fail("EBUSY")),
        // A network file system can repeat a request that had succeeded.
        () =>
          spyOn(fs, "linkSync").mockImplementation((from, to) => {
            link(from, to);
            fail("EEXIST");
          }),
      ];
      for (const inject of faults) {
        const { path } = tempDb();
        const { keychain } = fake();
        const spy = inject();
        const first = await load(path, keychain, { newKey }).finally(() => spy.mockRestore());
        fs.writeFileSync(path, "data");
        expect(await derived(await load(path, keychain))).toEqual(await derived(first));
      }
    },
  );

  test("an operator credential comes first, then the key file", async () => {
    const { dir, path } = tempDb();
    const credentials = [join(dir, "absent"), join(dir, "cred"), join(dir, "later")];
    put(join(dir, "cred"), `  ${HEX}\n`);
    put(join(dir, "later"), CANARY);
    put(`${path}.key`, `${OTHER}\n`);
    fs.writeFileSync(path, "data");
    const { keychain, items } = fake();
    const credential = await load(path, keychain, { credentials });
    expect(credential.source).toBe("credential");
    expect(await derived(credential)).toEqual(await from(HEX));
    const file = await load(path, keychain);
    expect(file.source).toBe("file");
    expect(await derived(file)).toEqual(await from(OTHER));
    expect(items.size).toBe(0);
  });

  test("a new key goes to a file only on request, and stays there", async () => {
    const { path } = tempDb();
    const { keychain, items } = fake();
    const first = await load(path, keychain, { newKey: "file" });
    expect(first.source).toBe("file");
    expect(fs.readFileSync(`${path}.key`, "utf8")).toMatch(HEX64);
    if (!WIN) expect(fs.statSync(`${path}.key`).mode & 0o777).toBe(0o600);
    const again = await load(path, keychain);
    expect([again.source, ...(await derived(again))]).toEqual(["file", ...(await derived(first))]);
    expect(items.size).toBe(0);
  });

  const BAD = ["", CANARY, HEX.slice(2), `${HEX}00`, HEX.toUpperCase(), "keychain:other"];
  test.each(
    ["credential", "key file", "keychain"].flatMap((place) => BAD.map((v) => [place, v] as const)),
  )("C-21 a malformed %s (%j) is key_invalid, with no fall through", async (place, value) => {
    const { dir, path } = tempDb();
    const { keychain, items } = fake();
    await load(path, keychain);
    const credentials = [join(dir, "cred")];
    if (place === "credential") put(join(dir, "cred"), value);
    if (place === "key file") put(`${path}.key`, value);
    if (place === "keychain") for (const name of items.keys()) items.set(name, value);
    const before = files(dir);
    const hidden = value ? [value] : [];
    await refused(() => load(path, keychain, { credentials }), "vault.key_invalid", ...hidden);
    expect(files(dir)).toEqual(before);
    expect(items.size).toBe(1);
  });

  test("C-21 a directory or a large file is not a key", async () => {
    const { dir, path } = tempDb();
    put(join(dir, "large"), `${HEX}${" ".repeat(1024)}`);
    const run = (file: string) => () => load(path, fake().keychain, { credentials: [file] });
    await refused(run(join(dir, "large")), "vault.key_invalid", HEX);
    await refused(run(dir), "vault.key_invalid", dir);
  });

  // biome-ignore format: compact table
  const MODES = [["cred", 0o604], ["cred", 0o601], ["node.db.key", 0o640], ["node.db.key", 0o604], ["node.db.key", 0o610]] as const;
  test.skipIf(WIN)("C-21 (POSIX only) files open to the wrong users are key_invalid", async () => {
    for (const [name, mode] of MODES) {
      const { dir, path } = tempDb();
      put(join(dir, name), HEX, mode);
      const run = () => load(path, fake().keychain, { credentials: [join(dir, "cred")] });
      await refused(run, "vault.key_invalid", HEX);
    }
    const { dir, path } = tempDb();
    put(join(dir, "cred"), HEX, 0o440);
    const keys = await load(path, fake().keychain, { credentials: [join(dir, "cred")] });
    expect(keys.source).toBe("credential");
  });

  test.each<[string, Partial<Keychain>]>([
    ["get throws", { get: throws }],
    ["set throws", { set: throws }],
    ["set is dropped", { set: async () => {} }],
    ["another key is read back", { get: async () => OTHER }],
  ])("C-21 a keychain where %s is key_unavailable, with no key file", async (_name, over) => {
    const { dir, path } = tempDb();
    const { keychain } = fake(over);
    await refused(() => load(path, keychain), "vault.key_unavailable", CANARY, OTHER);
    expect(files(dir)).toEqual([]);
  });

  test("a keychain that fails later is key_unavailable; one that lost the key is key_missing", async () => {
    const { dir, path } = tempDb();
    const { keychain, items } = fake();
    await load(path, keychain);
    const before = files(dir);
    const broken = { ...keychain, get: throws };
    await refused(() => load(path, broken), "vault.key_unavailable", CANARY);
    items.clear();
    await refused(() => load(path, keychain), "vault.key_missing");
    expect(files(dir)).toEqual(before);
    expect(items.size).toBe(0);
  });

  // biome-ignore format: compact table of database contents, -wal contents, "does it exist"
  test.each<[string, string | null, string | null, boolean]>([
    ["a database", "data", null, true], ["a database and a WAL", "data", "wal", true],
    ["only a WAL", null, "wal", true], ["an empty database with a WAL", "", "wal", true],
    ["an empty database", "", null, false], ["an empty WAL", null, "", false],
  ])("C-01 with no key and %s", async (_name, db, wal, exists) => {
    const { dir, path } = tempDb();
    if (db !== null) put(path, db);
    if (wal !== null) put(`${path}-wal`, wal);
    const before = files(dir);
    const { keychain, items } = fake();
    if (!exists) {
      expect((await load(path, keychain)).source).toBe("keychain");
      return;
    }
    for (const newKey of ["keychain", "file"] as const) {
      await refused(() => load(path, keychain, { newKey }), "vault.key_missing");
    }
    expect(items.size).toBe(0);
    expect(files(dir)).toEqual(before);
  });

  test("C-26 a path that cannot be used is a VaultError without the path", async () => {
    const run = (path: string) => () => load(path, fake().keychain);
    await refused(run(`${CANARY}\0`), "vault.key_unavailable", CANARY);
    await refused(run(join(tempDb().dir, CANARY, "node.db")), "vault.key_unavailable", CANARY);
  });
});

// Linux CI has no keychain, so probe by writing and removing a throwaway entry of our own.
const probe = { service: "hn-test-probe", name: `probe-${crypto.randomUUID()}` };
const hasKeychain = await Bun.secrets
  .set({ ...probe, value: "probe" })
  .then(() => Bun.secrets.delete(probe))
  .catch(() => false);

describe("osKeychain", () => {
  test.skipIf(!hasKeychain)("round trip (skipped when there is no OS keychain)", async () => {
    const name = `hn-test-${crypto.randomUUID()}`;
    expect(await osKeychain.get(name)).toBeNull();
    try {
      await osKeychain.set(name, HEX);
      expect(await osKeychain.get(name)).toBe(HEX);
    } finally {
      await Bun.secrets.delete({ service: "Home Node", name });
    }
    expect(await osKeychain.get(name)).toBeNull();
  });
});
