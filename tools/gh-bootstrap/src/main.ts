// gh-bootstrap: build the GitHub project (labels, milestones, issues, rulesets) from the repo's own plan files.
// Zero dependencies. Run: node tools/gh-bootstrap/src/main.ts [--dry-run | --apply] [options]

import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { Gh } from "./gh.ts";
import {
  buildMilestones,
  issueBody,
  issueLabels,
  issueTitle,
  loadLabels,
  loadPhases,
  loadPlanBuffer,
  loadTasks,
  TASK_MARKER_RE,
} from "./plan.ts";

const HELP = `gh-bootstrap: sync labels, milestones, issues and rulesets from the repo plan.

Usage: node tools/gh-bootstrap/src/main.ts [options]

  --dry-run          Print the plan, change nothing (default)
  --apply            Make the changes (idempotent; safe to re-run)
  --start YYYY-MM-DD Phase 0 start date; enables milestone due dates
  --pace full|part   full = full-time (default), part = half-time (calendar x2)
  --buffer N         Schedule buffer as a fraction (default: pace.buffer in phases.yml, else 0.25)
  --rulesets         Also apply branch/tag rulesets and repo security settings
  --only LIST        Comma list of: labels,milestones,issues (default all)
  --repo OWNER/REPO  Target repo (default: current git remote)
  --root DIR         Repo root (default: current directory)
  -h, --help
`;

const { values } = parseArgs({
  options: {
    "dry-run": { type: "boolean", default: false },
    apply: { type: "boolean", default: false },
    start: { type: "string" },
    pace: { type: "string", default: "full" },
    buffer: { type: "string" },
    rulesets: { type: "boolean", default: false },
    only: { type: "string" },
    repo: { type: "string" },
    root: { type: "string", default: "." },
    help: { type: "boolean", short: "h", default: false },
  },
  strict: true,
});

if (values.help) {
  console.log(HELP);
  process.exit(0);
}
if (values.apply && values["dry-run"]) fail("--apply and --dry-run are mutually exclusive");
if (values.pace !== "full" && values.pace !== "part") fail("--pace must be full or part");
if (values.start && !/^\d{4}-\d{2}-\d{2}$/.test(values.start)) fail("--start must be YYYY-MM-DD");
const root = resolve(values.root as string);
const buffer = values.buffer === undefined ? (loadPlanBuffer(root) ?? 0.25) : Number(values.buffer);
if (!Number.isFinite(buffer) || buffer < 0) fail("--buffer must be a non-negative number");
const apply = values.apply === true;
const gh = new Gh(apply, values.repo);
const only = new Set((values.only ?? "labels,milestones,issues").split(",").map((s) => s.trim()));
const stats = { create: 0, update: 0, same: 0 };

function fail(msg: string): never {
  console.error(`gh-bootstrap: ${msg}`);
  process.exit(2);
}
function log(kind: "+" | "~" | "=" | "!", msg: string): void {
  if (kind === "+") stats.create++;
  if (kind === "~") stats.update++;
  if (kind === "=") stats.same++;
  if (kind !== "=" || process.env.VERBOSE)
    console.log(`${apply ? "" : "[dry-run] "}${kind} ${msg}`);
}

console.log(
  `gh-bootstrap: ${apply ? "APPLY" : "DRY RUN"} on ${gh.repo ?? "current repo"} (root ${root})`,
);

// ---- labels ----------------------------------------------------------------------------------------------
const labels = loadLabels(root);
const knownLabels = new Set(labels.map((l) => l.name));
if (only.has("labels")) {
  const remote = gh.readJson<{ name: string; color: string; description: string }[]>([
    "label",
    "list",
    "--limit",
    "500",
    "--json",
    "name,color,description",
    ...gh.repoArgs(),
  ]);
  if (!remote)
    console.warn(
      "! could not read remote labels (gh missing/unauthenticated?); assuming none exist",
    );
  const have = new Map((remote ?? []).map((l) => [l.name.toLowerCase(), l]));
  for (const l of labels) {
    const cur = have.get(l.name.toLowerCase());
    if (!cur) {
      log("+", `label ${l.name}`);
      gh.write([
        "label",
        "create",
        l.name,
        "--color",
        l.color,
        "--description",
        l.description,
        ...gh.repoArgs(),
      ]);
    } else if (cur.color.toLowerCase() !== l.color || (cur.description ?? "") !== l.description) {
      log("~", `label ${l.name}`);
      gh.write([
        "label",
        "edit",
        l.name,
        "--color",
        l.color,
        "--description",
        l.description,
        ...gh.repoArgs(),
      ]);
    } else log("=", `label ${l.name}`);
  }
}

// ---- milestones ------------------------------------------------------------------------------------------
const phases = loadPhases(root);
const milestones = buildMilestones(phases, {
  start: values.start,
  pace: values.pace as "full" | "part",
  buffer,
});
if (only.has("milestones")) {
  const remote = gh.readJson<
    { number: number; title: string; description: string | null; due_on: string | null }[]
  >(["api", `repos/${gh.slug}/milestones?state=all&per_page=100`]);
  if (!remote) console.warn("! could not read remote milestones; assuming none exist");
  const have = new Map((remote ?? []).map((m) => [m.title, m]));
  for (const m of milestones) {
    const body: Record<string, string> = { title: m.title, description: m.description };
    if (m.dueOn) body.due_on = m.dueOn;
    const cur = have.get(m.title);
    if (!cur) {
      log("+", `milestone ${m.title}${m.dueOn ? ` (due ${m.dueOn.slice(0, 10)})` : ""}`);
      gh.api("POST", "repos/{slug}/milestones", body);
    } else if (
      (cur.description ?? "") !== m.description ||
      (m.dueOn && cur.due_on?.slice(0, 10) !== m.dueOn.slice(0, 10))
    ) {
      log("~", `milestone ${m.title}${m.dueOn ? ` (due ${m.dueOn.slice(0, 10)})` : ""}`);
      gh.api("PATCH", `repos/{slug}/milestones/${cur.number}`, body);
    } else log("=", `milestone ${m.title}`);
  }
}

// ---- issues ----------------------------------------------------------------------------------------------
if (only.has("issues")) {
  const tasks = loadTasks(root);
  const remote = gh.readJson<{ number: number; body: string | null }[]>([
    "issue",
    "list",
    "--state",
    "all",
    "--limit",
    "1000",
    "--json",
    "number,body",
    ...gh.repoArgs(),
  ]);
  if (!remote) console.warn("! could not read remote issues; assuming none exist");
  const existing = new Set<string>();
  for (const i of remote ?? []) {
    const m = TASK_MARKER_RE.exec(i.body ?? "");
    if (m) existing.add(m[1] as string);
  }
  const msByPhase = new Map(milestones.map((m) => [m.phaseId, m.title]));
  for (const t of tasks) {
    if (existing.has(t.id)) {
      log("=", `issue ${t.id}`);
      continue;
    }
    const { labels: ls, unknown } = issueLabels(t, knownLabels);
    if (unknown.length)
      console.warn(`! ${t.id}: labels not in labels.yml, skipped: ${unknown.join(", ")}`);
    const ms = msByPhase.get(t.phase);
    if (!ms) console.warn(`! ${t.id}: no milestone for phase ${t.phase}`);
    log("+", `issue ${issueTitle(t)}${ms ? ` -> ${ms}` : ""}`);
    const args = [
      "issue",
      "create",
      "--title",
      issueTitle(t),
      "--body-file",
      "-",
      ...gh.repoArgs(),
    ];
    for (const l of ls) args.push("--label", l);
    if (ms) args.push("--milestone", ms);
    gh.write(args, issueBody(t));
  }
  if (tasks.length === 0) console.log("= no tasks found in docs/workstreams/WS*.md front matter");
}

// ---- rulesets and repo security --------------------------------------------------------------------------
if (values.rulesets) {
  const remote = gh.readJson<{ id: number; name: string }[]>(["api", `repos/${gh.slug}/rulesets`]);
  if (!remote) console.warn("! could not read remote rulesets; assuming none exist");
  const ids = new Map((remote ?? []).map((r) => [r.name, r.id]));
  const admin = (mode: "always" | "pull_request") => [
    { actor_id: 5, actor_type: "RepositoryRole", bypass_mode: mode },
  ];
  const rulesets = [
    {
      name: "main",
      target: "branch",
      enforcement: "active",
      conditions: { ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [] } },
      // Admin may bypass only through a PR. Coding agents get no merge rights. ci-ok is the single required check.
      bypass_actors: admin("pull_request"),
      rules: [
        { type: "deletion" },
        { type: "non_fast_forward" },
        { type: "required_linear_history" },
        {
          type: "pull_request",
          parameters: {
            required_approving_review_count: 0,
            dismiss_stale_reviews_on_push: true,
            require_code_owner_review: false,
            require_last_push_approval: false,
            required_review_thread_resolution: true,
          },
        },
        {
          type: "required_status_checks",
          parameters: {
            strict_required_status_checks_policy: false,
            required_status_checks: [{ context: "ci-ok" }],
          },
        },
      ],
    },
    {
      name: "release-tags",
      target: "tag",
      enforcement: "active",
      conditions: { ref_name: { include: ["refs/tags/v*"], exclude: [] } },
      bypass_actors: admin("always"), // owner-only
      rules: [{ type: "creation" }, { type: "update" }, { type: "deletion" }],
    },
  ];
  for (const r of rulesets) {
    const id = ids.get(r.name);
    if (id === undefined) {
      log("+", `ruleset ${r.name}`);
      gh.api("POST", "repos/{slug}/rulesets", r);
    } else {
      log("~", `ruleset ${r.name} (id ${id})`);
      gh.api("PUT", `repos/{slug}/rulesets/${id}`, r);
    }
  }
  log("~", "repo: secret scanning + push protection");
  gh.api("PATCH", "repos/{slug}", {
    security_and_analysis: {
      secret_scanning: { status: "enabled" },
      secret_scanning_push_protection: { status: "enabled" },
    },
  });
  log("~", "repo: private vulnerability reporting");
  gh.api("PUT", "repos/{slug}/private-vulnerability-reporting");
  log("~", "repo: dependabot alerts (Renovate opens the PRs)");
  gh.api("PUT", "repos/{slug}/vulnerability-alerts");
}

console.log(
  `gh-bootstrap: ${stats.create} to create, ${stats.update} to update, ${stats.same} unchanged${apply ? "" : " (dry run; re-run with --apply)"}`,
);
