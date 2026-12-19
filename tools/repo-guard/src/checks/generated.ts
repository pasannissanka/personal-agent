// `generated`: generated outputs change only together with their source (C-18).
// Fails when specs/dist/** or crates/hn-specs/src/generated/** changed without a source: the Zod schemas or the
// generator that renders them. `specs:check` proves the committed output equals generator(source) either way.
import { matchAny } from "../glob.ts";
import { type CheckContext, type CheckResult, type Finding, result } from "../types.ts";

export const GENERATED_OUTPUTS = ["specs/dist/**", "crates/hn-specs/src/generated/**"] as const;
// Every source must stay inside the CI `ts` path filter (ci.yml `changes`): only the `ts` job runs `specs:check`.
export const GENERATED_SOURCES = [
  "packages/spec-schema/**",
  "tools/codegen/src/**",
  "tools/codegen/rust/**",
] as const;
const IGNORED = ["**/.gitkeep"];

export function checkGeneratedFiles(files: readonly string[]): Finding[] {
  const outputs = files.filter((f) => matchAny(GENERATED_OUTPUTS, f) && !matchAny(IGNORED, f));
  if (outputs.length === 0) return [];
  if (files.some((f) => matchAny(GENERATED_SOURCES, f))) return [];
  return outputs.map((file) => ({
    file,
    message:
      "generated output changed without a packages/spec-schema or tools/codegen change; edit the source and run `pnpm specs:gen`",
    cids: ["C-18"],
  }));
}

export function checkGenerated(ctx: CheckContext): CheckResult {
  const files = ctx.files ?? [];
  const notes = files.length === 0 ? ["no changed files given"] : [`${files.length} changed files`];
  return result("generated", checkGeneratedFiles(files), notes);
}
