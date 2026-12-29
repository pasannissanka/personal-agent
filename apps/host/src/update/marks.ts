/**
 * The marks of the versions, one line each, in the data directory. Every version and every starter must be able to read
 * them, so this format only grows, and what a reader does not know counts as no mark:
 *
 *     1.2.0 good                      it has served local clients, and is never left
 *     1.3.0 starts 2 store.closed     so many starts without a mark, and how the last one failed when hostd could tell
 *     1.3.0 failed store.rolled_back  it is not started again while there is another version
 */
import {
  closeSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

const FILE = "version-marks";
const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;
const CODE = /^[a-z]+\.[a-z_]+$/;

/** After so many starts without a mark, a version has failed. The starters count them. */
const MOST_STARTS = 3;

/** What the next start may find different without another version. */
const NOT_THE_VERSION: ReadonlySet<string | undefined> = new Set([
  "cli.node_in_use",
  // The keyring is locked. Every version needs the same key.
  "vault.key_unavailable",
  "vault.key_missing",
]);

export interface Mark {
  version: string;
  state: "good" | "starts" | "failed";
  starts: number;
  code: string | undefined;
}

function parse(line: string): Mark | undefined {
  const [version = "", state, ...rest] = line.trim().split(/\s+/);
  if (!VERSION.test(version)) return undefined;
  const code = rest.find((word) => CODE.test(word));
  if (state === "good") return { version, state, starts: 0, code: undefined };
  if (state === "failed") return { version, state, starts: 0, code };
  const starts = Number(rest[0]);
  if (state !== "starts" || !Number.isSafeInteger(starts) || starts < 1) return undefined;
  return { version, state, starts, code };
}

function linesOf(dataDir: string): string[] {
  try {
    return readFileSync(join(dataDir, FILE), "utf8").split("\n").filter(Boolean);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
    throw error;
  }
}

/** The version that the starter runs: the name of the folder. Undefined in development and in the container. */
export function installedVersion(program: string): string | undefined {
  const folder = dirname(program);
  const version = basename(folder);
  const isInstalled = basename(dirname(folder)) === "versions" && VERSION.test(version);
  return isInstalled ? version : undefined;
}

function isNewer(a: string, b: string): boolean {
  const [x, y] = [VERSION.exec(a), VERSION.exec(b)];
  for (const part of [1, 2, 3]) {
    const difference = Number(x?.[part]) - Number(y?.[part]);
    if (difference !== 0) return difference > 0;
  }
  // 1.0.0 is newer than 1.0.0-rc.1.
  if (!x?.[4] || !y?.[4]) return !x?.[4] && Boolean(y?.[4]);
  return x[4].localeCompare(y[4], "en", { numeric: true }) > 0;
}

/** The newest version that failed and that no good one has followed, for the user. */
export function failedVersion(dataDir: string): Mark | undefined {
  let marks: Mark[] = [];
  try {
    marks = linesOf(dataDir).flatMap((line) => parse(line) ?? []);
  } catch {
    // It is only a hint.
  }
  let newest: Mark | undefined;
  for (const mark of marks) {
    if (mark.state !== "starts" && (!newest || isNewer(mark.version, newest.version)))
      newest = mark;
  }
  return newest?.state === "failed" ? newest : undefined;
}

export type MarkStep = "written" | "renamed";

/** What hostd says about its own version. None of this throws: a mark must not stop hostd. */
export class StartMarks {
  readonly #version: string;
  readonly #onStep: (step: MarkStep) => void;

  constructor(version: string, onStep: (step: MarkStep) => void = () => {}) {
    this.#version = version;
    this.#onStep = onStep;
  }

  /** It serves local clients. False when that could not be stored: say it again later. */
  serves(dataDir: string): boolean {
    return this.#change(dataDir, () => "good");
  }

  /** It ends before that. `code` is that of the error, or undefined when hostd was told to stop. */
  ends(dataDir: string, code: string | undefined, isSetting: boolean): boolean {
    // A newer version has updated the database, so only that one can run. It failed, but gets one more start each time.
    if (code === "store.schema_newer") {
      const failed = failedVersion(dataDir);
      // One that failed its check has never run, so it is not the one.
      const canBe = failed && failed.code !== "starter.check_failed";
      if (canBe && isNewer(failed.version, this.#version)) {
        const words = `starts ${MOST_STARTS - 1}${failed.code ? ` ${failed.code}` : ""}`;
        return this.#change(dataDir, () => words, failed.version);
      }
    }
    return this.#change(dataDir, (mark) => {
      if (code === "store.rolled_back") return `failed ${code}`;
      if (mark?.state !== "starts") return undefined;
      const isCounted = code !== undefined && !isSetting && !NOT_THE_VERSION.has(code);
      if (isCounted) return `starts ${mark.starts} ${CODE.test(code) ? code : "host.internal"}`;
      return mark.starts > 1 ? `starts ${mark.starts - 1}` : null;
    });
  }

  /** `next` gives the words after the version, null for no mark, or undefined to leave it as it is. */
  #change(
    dataDir: string,
    next: (mark: Mark | undefined) => string | null | undefined,
    version = this.#version,
  ): boolean {
    const draft = join(dataDir, `${FILE}.tmp`);
    try {
      const lines = linesOf(dataDir);
      const isMine = (line: string) => line.split(/\s/, 1)[0] === version;
      const mine = lines.findLast(isMine);
      const mark = mine === undefined ? undefined : parse(mine);
      // The database may be updated, so there is no way back from it.
      if (mark?.state === "good") return true;
      const words = next(mark);
      if (words === undefined) return true;
      const kept = lines.filter((line) => !isMine(line));
      if (words !== null) kept.push(`${version} ${words}`);
      const file = openSync(draft, "w", 0o600);
      try {
        writeFileSync(file, kept.map((line) => `${line}\n`).join(""));
        fsyncSync(file);
      } finally {
        closeSync(file);
      }
      this.#onStep("written");
      renameSync(draft, join(dataDir, FILE));
      this.#onStep("renamed");
      return true;
    } catch {
      rmSync(draft, { force: true });
      return false;
    }
  }
}
