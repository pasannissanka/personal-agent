// `agents-sync`: every workspace dir has README.md, AGENTS.md (<=40 lines) and CLAUDE.md == "@AGENTS.md".
// Root AGENTS.md <=200 lines; root CLAUDE.md starts with "@AGENTS.md" and adds <=40 lines.
import { exists, isDir, lineCount, readText, subdirs } from "../fsutil.ts";
import { type CheckContext, type CheckResult, type Finding, result } from "../types.ts";

export const PACKAGE_PARENTS = ["apps", "packages", "crates", "tools", "packs"] as const;
export const SINGLE_DIRS = ["specs", "evals", "e2e"] as const;
export const PACKAGE_AGENTS_MAX = 40;
export const ROOT_AGENTS_MAX = 200;
export const ROOT_CLAUDE_EXTRA_MAX = 40;

export function workspaceDirs(root: string): string[] {
  const dirs: string[] = [];
  for (const parent of PACKAGE_PARENTS) dirs.push(...subdirs(root, parent));
  for (const d of SINGLE_DIRS) dirs.push(d);
  return dirs;
}

const PLACEHOLDER = /\{\{\s*[a-z_]+\s*\}\}/;

/** `{{name}}`-style placeholders left over from templates/. */
export function unfilled(file: string, text: string | undefined): Finding[] {
  if (text === undefined) return [];
  const lines = text.split(/\r?\n/);
  const i = lines.findIndex((l) => PLACEHOLDER.test(l));
  if (i === -1) return [];
  const ph = PLACEHOLDER.exec(lines[i] ?? "")?.[0] ?? "";
  return [
    { file, line: i + 1, message: `unfilled template placeholder ${ph} (see templates/README.md)` },
  ];
}

export function checkDir(root: string, dir: string): Finding[] {
  const f: Finding[] = [];
  if (!isDir(root, dir)) return [{ file: dir, message: "expected directory is missing" }];
  if (!exists(root, `${dir}/README.md`))
    f.push({ file: `${dir}/README.md`, message: "missing README.md" });
  f.push(...unfilled(`${dir}/README.md`, readText(root, `${dir}/README.md`)));
  const agents = readText(root, `${dir}/AGENTS.md`);
  f.push(...unfilled(`${dir}/AGENTS.md`, agents));
  if (agents === undefined) {
    f.push({
      file: `${dir}/AGENTS.md`,
      message: "missing AGENTS.md (copy templates/package/AGENTS.md.tmpl)",
    });
  } else if (lineCount(agents) > PACKAGE_AGENTS_MAX) {
    f.push({
      file: `${dir}/AGENTS.md`,
      message: `AGENTS.md has ${lineCount(agents)} lines (max ${PACKAGE_AGENTS_MAX}); link docs instead of restating`,
    });
  }
  const claude = readText(root, `${dir}/CLAUDE.md`);
  if (claude === undefined) {
    f.push({
      file: `${dir}/CLAUDE.md`,
      message: 'missing CLAUDE.md (must contain exactly "@AGENTS.md")',
    });
  } else if (claude.trim() !== "@AGENTS.md") {
    f.push({
      file: `${dir}/CLAUDE.md`,
      message: 'CLAUDE.md must contain exactly "@AGENTS.md"; put rules in AGENTS.md',
    });
  }
  return f;
}

export function checkRoot(root: string): Finding[] {
  const f: Finding[] = [];
  const agents = readText(root, "AGENTS.md");
  if (agents === undefined) f.push({ file: "AGENTS.md", message: "missing root AGENTS.md" });
  else if (lineCount(agents) > ROOT_AGENTS_MAX)
    f.push({
      file: "AGENTS.md",
      message: `root AGENTS.md has ${lineCount(agents)} lines (max ${ROOT_AGENTS_MAX})`,
    });
  const claude = readText(root, "CLAUDE.md");
  if (claude === undefined) f.push({ file: "CLAUDE.md", message: "missing root CLAUDE.md" });
  else {
    const lines = claude.split(/\r?\n/);
    if ((lines[0] ?? "").trim() !== "@AGENTS.md")
      f.push({
        file: "CLAUDE.md",
        line: 1,
        message: 'root CLAUDE.md must start with "@AGENTS.md"',
      });
    if (lineCount(claude) - 1 > ROOT_CLAUDE_EXTRA_MAX)
      f.push({
        file: "CLAUDE.md",
        message: `root CLAUDE.md adds ${lineCount(claude) - 1} lines (max ${ROOT_CLAUDE_EXTRA_MAX})`,
      });
  }
  return f;
}

export function checkAgentsSync(ctx: CheckContext): CheckResult {
  const dirs = workspaceDirs(ctx.root);
  const findings = [...checkRoot(ctx.root), ...dirs.flatMap((d) => checkDir(ctx.root, d))];
  return result("agents-sync", findings, [`${dirs.length} workspace dirs checked`]);
}
