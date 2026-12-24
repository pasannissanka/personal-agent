import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkStartup, type Environment, looksJailed } from "./startup";

const dev = { HN_DEV_UNJAILED: "1" };
const unjailed = { ok: false, code: "agentd.unjailed" };
const inCi = { ok: false, code: "agentd.unjailed_in_ci" };

// Put together at run time, so that no scanner takes this file for a leak.
const many = "a1B2c3D4e5F6".repeat(3);
const VALUES = [
  [`${["-----BEGIN", "PRIVATE KEY-----"].join(" ")}\n${many}`, many], // private key block
  [[`eyJ${"hbGciOiJIUzI1NiJ9"}`, `eyJ${"zdWIiOiJ0ZXN0In0"}`, many].join("."), many], // JWT
  [["sk", many].join("-"), many],
  [["ghp", many].join("_"), many], // GitHub token
  [["npm", many].join("_"), many],
  [["hf", many].join("_"), many],
  [`ASIA${many}`, many],
  [["postgres://synthetic", "zzpass@db.example.test/x"].join(":"), "zzpass"],
  [["postgres://synthetic", "zz/pass@db.example.test/x"].join(":"), "zz/pass"],
];
const NAMES = `OPENAI_API_KEY GITHUB_TOKEN DB_PASSWORD AWS_SECRET_ACCESS_KEY SSH_AUTH_SOCK
  DBUS_SESSION_BUS_ADDRESS CREDENTIALS_DIRECTORY openaiApiKey MYSQL_PWD
  GPG_PASSPHRASE SSHPASS PGPASSFILE GNOME_KEYRING_CONTROL KEYCHAIN_PATH ENCRYPTIONKEY dbKey BEARER SLACK_WEBHOOK_URL`.split(
  /\s+/,
);
const SECRETS = [
  ...NAMES.map((name) => [name, "zz-canary", "zz-canary"] as const),
  ...VALUES.map(([value = "", part = ""], i) => [`HARMLESS_${i}`, value, part] as const),
];
const MODES: [string, Environment, boolean][] = [
  ["jailed", {}, true],
  ["in development", dev, false],
];

it("looksJailed is false in the test process", () => expect(looksJailed()).toBe(false));

const IMPORTS = /^(?:import|export)\b(?!\().*?["'].*?["']/gms;
it("C-01 main.ts loads nothing but the startup check before that check has passed", () => {
  const main = readFileSync(new URL("./main.ts", import.meta.url), "utf8");
  const statics = main.match(IMPORTS) ?? [];
  expect(statics).toEqual(['import { checkStartup, looksJailed } from "./startup"']);
  const startup = readFileSync(new URL("./startup.ts", import.meta.url), "utf8");
  expect(startup.match(/\bfrom\s*"[^"]*"|\bimport\s*["(].*/g)).toEqual(['from "node:fs"']);
  expect(main.indexOf("await import(")).toBeGreaterThan(main.indexOf("refuse(startup.code"));
});

describe("checkStartup: the jail (C-07)", () => {
  it.each<[string, Environment, boolean, object]>([
    ["jailed", {}, true, { ok: true, unjailed: false }],
    ["jailed in CI", { CI: "true" }, true, { ok: true, unjailed: false }],
    ["bare", {}, false, unjailed],
    ["bare with the flag", dev, false, { ok: true, unjailed: true }],
    ...["", "0", "true", "yes"].map((value): [string, Environment, boolean, object] => [
      `bare with the flag "${value}"`,
      { HN_DEV_UNJAILED: value },
      false,
      unjailed,
    ]),
    [
      'bare with the flag, CI="false"',
      { ...dev, CI: "false" },
      false,
      { ok: true, unjailed: true },
    ],
    ['bare with the flag, CI=""', { ...dev, CI: "" }, false, { ok: true, unjailed: true }],
    ['bare with the flag, CI="1"', { ...dev, CI: "1" }, false, inCi],
    ["jailed with the flag in CI", { ...dev, CI: "true" }, true, inCi],
  ])("C-07 %s", (_what, env, jailed, expected) => {
    expect(checkStartup(env, jailed)).toEqual(expected);
  });

  it("C-07 HN_DEV_UNJAILED refused when CI=true", () => {
    expect(checkStartup({ ...dev, CI: "true" }, false)).toEqual(inCi);
  });
});

describe.each(MODES)("checkStartup: secrets, %s (C-01)", (_mode, base, jailed) => {
  it.each(SECRETS)("C-01 refuses %s and never repeats its value (C-21)", (name, value, part) => {
    const result = checkStartup({ ...base, [name]: value }, jailed);
    expect(result).toEqual({ ok: false, code: "agentd.secret_in_env", names: [name] });
    expect(JSON.stringify(result)).not.toContain(part);
  });

  it("C-01 accepts ordinary variables and empty secret-looking ones", () => {
    const names = "LANG TZ PWD OLDPWD PATH HOME KEYBOARD TERM XDG_SESSION_ID".split(" ");
    const env = Object.fromEntries(names.map((name) => [name, "/synthetic/value"]));
    const all = { ...env, ...base, OPENAI_API_KEY: "", SSH_AUTH_SOCK: "" };
    expect(checkStartup(all, jailed)).toMatchObject({ ok: true });
  });
});
