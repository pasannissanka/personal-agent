// `fixture-refs`: nothing outside tools/repo-guard references tools/repo-guard/fixtures (C-24).
// That tree holds deliberate boundary violations, so `pnpm boundaries` and Biome exclude it. An import
// (or a tsconfig path, package.json export, workspace glob) from product code into it would be cruised
// and linted by nothing. Code, script and config files are scanned; prose (Markdown) may mention the
// tree. Known limit: a path built at runtime (`join("repo-guard", "fixtures")`) or a glob such as
// `tools/*/fixtures` is not a literal reference and is left to review.
import { listFiles, readText } from "../fsutil.ts";
import { type CheckContext, type CheckResult, type Finding, result } from "../types.ts";

/** Files that may name the tree: the depcruise and Biome configs that exclude it. */
export const FIXTURE_REFS_ALLOWED: readonly string[] = [".dependency-cruiser.cjs", "biome.json"];

/** Code, script and config files. Markdown and other prose are not scanned. */
const SCANNED = /\.(?:[cm]?[jt]sx?|json[c5]?|ya?ml|toml|rs|sh|ps1)$/;

/** `repo-guard/fixtures` with either slash, or any run of them (`repo-guard\\fixtures`). */
const REF = /repo-guard[\\/]+fixtures\b/;

export function scanFixtureRefs(file: string, text: string): Finding[] {
  const findings: Finding[] = [];
  text.split(/\r?\n/).forEach((line, i) => {
    if (REF.test(line)) {
      findings.push({
        file,
        line: i + 1,
        message:
          "references tools/repo-guard/fixtures, which pnpm boundaries and Biome exclude; nothing outside tools/repo-guard may use it",
        cids: ["C-24"],
      });
    }
  });
  return findings;
}

export function checkFixtureRefs(ctx: CheckContext): CheckResult {
  const files = (ctx.files ?? listFiles(ctx.root)).filter(
    (f) =>
      !f.startsWith("tools/repo-guard/") && !FIXTURE_REFS_ALLOWED.includes(f) && SCANNED.test(f),
  );
  const findings: Finding[] = [];
  for (const f of files) {
    const text = readText(ctx.root, f);
    if (text !== undefined) findings.push(...scanFixtureRefs(f, text));
  }
  return result("fixture-refs", findings, [`${files.length} files scanned`]);
}
