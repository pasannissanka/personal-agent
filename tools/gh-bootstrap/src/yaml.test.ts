import assert from "node:assert/strict";
import { test } from "node:test";
import { parseFrontMatter, parseYaml } from "./yaml.ts";

test("maps, lists of maps, flow lists, comments", () => {
  const y = parseYaml(`
labels:
  - name: "type:task"   # comment
    color: "1d76db"
  - name: ws:02
    tags: [a, "b, c"]
n: 3
ok: true
`);
  assert.deepEqual(y, {
    labels: [
      { name: "type:task", color: "1d76db" },
      { name: "ws:02", tags: ["a", "b, c"] },
    ],
    n: 3,
    ok: true,
  });
});

test("list at the same indent as its key, block scalars", () => {
  const y = parseYaml(`tasks:
- id: WS02-P1-03
  acceptance: |
    line one
    line two
  labels:
    - area:host
- id: WS02-P1-04
  title: Folded > text
`);
  assert.deepEqual(y, {
    tasks: [
      { id: "WS02-P1-03", acceptance: "line one\nline two\n", labels: ["area:host"] },
      { id: "WS02-P1-04", title: "Folded > text" },
    ],
  });
});

test("front matter", () => {
  const fm = parseFrontMatter(
    "---\nws: WS02\ntasks:\n  - id: WS02-P1-01\n    title: x\n---\n# Body\n",
  );
  assert.equal(fm.body, "# Body\n");
  assert.deepEqual(fm.data, { ws: "WS02", tasks: [{ id: "WS02-P1-01", title: "x" }] });
});
