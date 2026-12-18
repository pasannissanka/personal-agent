import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Task } from "./plan.ts";
import {
  addDays,
  buildMilestones,
  issueBody,
  issueLabels,
  loadPhases,
  loadTasks,
  normalizePhaseId,
  TASK_MARKER_RE,
} from "./plan.ts";

test("due dates are cumulative and scale with pace and buffer", () => {
  const phases = [
    { id: "P0", title: "Foundations", weeks: 3, gate: "g0" },
    { id: "P1", title: "Host", weeks: 6, gate: "g1" },
  ];
  const full = buildMilestones(phases, { start: "2027-01-04", pace: "full", buffer: 0 });
  assert.equal(full[0]?.dueOn, "2027-01-25T00:00:00Z");
  assert.equal(full[1]?.dueOn, "2027-03-08T00:00:00Z");
  const part = buildMilestones(phases, { start: "2027-01-04", pace: "part", buffer: 0 });
  assert.equal(part[0]?.dueOn, "2027-02-15T00:00:00Z");
  assert.equal(buildMilestones(phases, { pace: "full", buffer: 0.25 })[0]?.dueOn, null);
  assert.equal(addDays("2027-12-31", 1), "2028-01-01");
});

test("issue body carries a dedupe marker that round-trips", () => {
  const t: Task = {
    id: "WS04-P1-03",
    title: "Loop",
    phase: "P1",
    workstream: "WS04",
    acceptance: ["a", "b"],
    labels: [],
    agentReady: true,
    source: "docs/workstreams/WS04-x.md",
  };
  assert.equal(TASK_MARKER_RE.exec(issueBody(t))?.[1], "WS04-P1-03");
  const { labels, unknown } = issueLabels(t, new Set(["type:task", "ws:04", "agent:ready"]));
  assert.deepEqual(labels, ["type:task", "ws:04", "agent:ready"]);
  assert.deepEqual(unknown, []);
  assert.equal(normalizePhaseId(1), "P1");
});

test("every workstream card in the repo parses (front matter not mangled by a formatter)", () => {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const phases = new Set(loadPhases(root).map((p) => p.id));
  const tasks = loadTasks(root);
  assert.ok(tasks.length > 0);
  for (const t of tasks) assert.ok(phases.has(t.phase), `${t.id}: unknown phase ${t.phase}`);
});
