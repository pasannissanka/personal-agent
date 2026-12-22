// C-28: pii-scan finds e-mail, phone and national-ID shapes in packs, evals and spec fixtures.
// Every "real looking" value here is impossible on purpose (all-zero numbers, an unused TLD).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkPiiScan, scanPii } from "./checks/pii-scan.ts";
import { fixture, tempRepo } from "./testutil.ts";

const FLAGGED: [kind: RegExp, value: string][] = [
  [/e-?mail/i, "persona@invented-mail.zz"],
  [/e-?mail/i, "persona@example.com.invented.zz"],
  [/phone/i, "+1-000-000-0000"],
  [/phone/i, "+00 000 000"],
  [/phone/i, "+00.000.000.0000"],
  [/phone/i, "000-000-0000"],
  [/phone/i, "(000) 000-0000"],
  [/phone/i, "+1-000-555-0200"],
  [/SSN|social security/i, "000-12-3456"],
  [/NIC|national id/i, "000000000V"],
  [/NIC|national id/i, "000000000x"],
];

const ALLOWED = [
  "a@example.com a@mail.example.org a@example.net",
  "a@x.test a@x.example a@x.invalid a@x.localhost",
  "+1-555-0100 +1-555-0199",
  "202-555-0101 (202) 555-0101 +1 (202) 555-0150",
  "@hn/testkit pkg@1.0.0",
  "2026-12-17 2026-12-17T06:00:00+05:30 06:00-14:00",
  "01ARZ3NDEKTSV4RRFFQ69G5FAV",
  "123e4567-e89b-12d3-a456-426614174000 00000000-0000-0000-0000-000000000000",
  "1.2.3-rc.1+build.5",
  "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b",
  "1700000000000 123456789 3.14159265358979",
];

describe("C-28 pii-scan", () => {
  it("flags each kind with file, line and C-ID, never echoing the value", () => {
    for (const [kind, value] of FLAGGED) {
      const found = scanPii("packs/core/x.md", `clean line\nvalue: ${value} end\n`);
      assert.equal(found.length, 1, value);
      assert.equal(found[0]?.file, "packs/core/x.md");
      assert.equal(found[0]?.line, 2, value);
      assert.deepEqual(found[0]?.cids, ["C-28"]);
      const message = found[0]?.message ?? "";
      assert.match(message, kind, value);
      assert.ok(!message.includes(value), "the message must not repeat the value");
      assert.doesNotMatch(message, /invented|000[-. ]?000|000-12|3456/, value);
    }
  });

  it("ignores reserved domains, fictional 555-01xx numbers and look-alike data", () => {
    for (const line of ALLOWED) assert.deepEqual(scanPii("evals/x.md", line), [], line);
  });

  it("sees through JSON escapes and digits that follow a number", () => {
    const flagged = ["+1-000-000-0000", "000-000-0000", "000-12-3456", "000000000V"];
    for (const v of flagged)
      assert.equal(scanPii("evals/x.jsonl", `{"t":"call\\n${v}\\u0020now"}`).length, 1, v);
    assert.equal(scanPii("evals/x.md", "+1-000-000-0000 2026-12-17").length, 1);
    assert.deepEqual(scanPii("evals/x.md", "+1-555-0100 2026-12-17"), []);
  });

  it("stays fast on a long token with no @", () => {
    const start = performance.now();
    assert.deepEqual(scanPii("evals/x.json", "a".repeat(200_000)), []);
    assert.ok(performance.now() - start < 2_000);
  });

  it("reports a file it cannot read instead of skipping it", () => {
    const t = tempRepo({
      "evals/big.json": "x".repeat(2 * 1024 * 1024 + 1),
      "packs/core/nul.md": "a\0b",
      "specs/fixtures/photo.png": "x",
    });
    try {
      const r = checkPiiScan({ root: t.root });
      assert.equal(r.findings.length, 3);
      for (const f of r.findings) assert.match(f.message, /cannot be scanned/);
    } finally {
      t.cleanup();
    }
  });

  it("scans only the root packs/, evals/ and specs/fixtures/ trees", () => {
    const r = checkPiiScan({ root: fixture("pii-scan", "bad") });
    assert.deepEqual(r.findings.map((f) => f.file).sort(), [
      "evals/cases.jsonl",
      "packs/core/note.md",
      "specs/fixtures/person.json",
    ]);
    assert.equal(r.ok, false);
  });

  it("narrows to the given files", () => {
    const files = ["evals/cases.jsonl", "docs/outside.md"];
    const r = checkPiiScan({ root: fixture("pii-scan", "bad"), files });
    assert.deepEqual(
      r.findings.map((f) => f.file),
      ["evals/cases.jsonl"],
    );
  });
});
