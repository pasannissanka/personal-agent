// Thin wrapper over the `gh` CLI. Reads always run; mutations run only when `apply` is true.
import { execFileSync } from "node:child_process";

export class Gh {
  apply: boolean;
  repo: string | undefined;
  constructor(apply: boolean, repo?: string) {
    this.apply = apply;
    this.repo = repo;
  }

  /** `{owner}/{repo}` is expanded by gh from the current git remote when --repo is not given. */
  get slug(): string {
    return this.repo ?? "{owner}/{repo}";
  }

  private exec(args: string[], input?: string): string {
    return execFileSync("gh", args, {
      encoding: "utf8",
      input,
      stdio: ["pipe", "pipe", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
    });
  }

  /** Read-only call. Returns undefined when gh is missing, unauthenticated, or the repo is unreachable. */
  tryRead(args: string[]): string | undefined {
    try {
      return this.exec(args);
    } catch {
      return undefined;
    }
  }

  readJson<T>(args: string[]): T | undefined {
    const out = this.tryRead(args);
    if (out === undefined) return undefined;
    try {
      return JSON.parse(out) as T;
    } catch {
      return undefined;
    }
  }

  /** Mutation: skipped (returns undefined) in dry-run. Throws on failure when applying. */
  write(args: string[], input?: string): string | undefined {
    if (!this.apply) return undefined;
    return this.exec(args, input);
  }

  api(method: string, path: string, body?: unknown): string | undefined {
    const args = ["api", "-X", method, path.replace("{slug}", this.slug)];
    if (body !== undefined) args.push("--input", "-");
    return this.write(args, body === undefined ? undefined : JSON.stringify(body));
  }

  repoArgs(): string[] {
    return this.repo ? ["-R", this.repo] : [];
  }
}
