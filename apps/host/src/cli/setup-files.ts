/**
 * Puts a new setup in place of the old one: three files and the provider's key, all of them or none, also when the power
 * goes in between. `setup-change.json` holds what is still to be done. Once it names the new files, they count, and
 * hostd finishes the change at its next start. Before that, only the new key could be left over, and it is deleted.
 */
import { randomBytes } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Redacted } from "@hn/log";
import type { ModelRouting } from "@hn/spec-schema";
import { validate } from "@hn/validate";
import { loadProviders, providersIn, type Remote } from "../egress/index";
import type { Vault } from "../vault/index";
import { CliError } from "./errors";
import { providersFile, routingFile } from "./models";
import { type Settings, settingsFile, settingsIn } from "./settings";

export interface NewFiles {
  settings: Settings;
  /** Undefined to leave the file as it is. */
  providers?: Readonly<Record<string, Remote>>;
  routing: ModelRouting;
}

interface Rest {
  files?: NewFiles;
  /** Keys to delete, unless the providers file names them. Never the keys themselves (C-21). */
  drop: string[];
}

export type SetupStep = "announced" | "key" | "decided" | "settings" | "providers" | "routing";

/** Makes a rename last. Windows has no such call for a directory. */
function flushDirectory(dir: string): void {
  if (process.platform === "win32") return;
  const handle = openSync(dir, "r");
  try {
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
}

/** The old file or the new one, never a part. */
function replace(file: string, content: unknown): void {
  const draft = `${file}.${randomBytes(8).toString("hex")}`;
  try {
    const text = `${JSON.stringify(content, null, 2)}\n`;
    writeFileSync(draft, text, { flag: "wx", mode: 0o600, flush: true });
    renameSync(draft, file);
    flushDirectory(dirname(file));
  } finally {
    rmSync(draft, { force: true });
  }
}

const isProviderKey = (ref: unknown) =>
  typeof ref === "string" && ref.length <= 128 && /^provider\/[a-z0-9_-]+$/.test(ref);

const unfinished = () =>
  new CliError(
    "cli.bad_setting",
    "setup-change.json holds a change of the setup that cannot be finished: a file in the data directory cannot be written or read",
  );

export class SetupFiles {
  readonly #dataDir: string;
  readonly #rest: string;
  readonly #vault: Vault;
  readonly #onStep: (step: SetupStep) => void;

  constructor(options: { dataDir: string; vault: Vault; onStep?: (step: SetupStep) => void }) {
    this.#dataDir = options.dataDir;
    this.#rest = join(options.dataDir, "setup-change.json");
    this.#vault = options.vault;
    this.#onStep = options.onStep ?? (() => {});
  }

  /** What is on the disk, for a hash of it. Null for a file that is missing, false for one that cannot be read. */
  texts(): (string | false | null)[] {
    return this.#all().map((file) => {
      const found = statSync(file, { throwIfNoEntry: false });
      if (!found) return null;
      // No file could take its place, so no change could be finished.
      if (!found.isFile()) {
        throw new CliError("cli.bad_setting", `${basename(file)} in the data directory is no file`);
      }
      try {
        return readFileSync(file, "utf8");
      } catch {
        return false;
      }
    });
  }

  /** When the files last changed, in epoch milliseconds. A program can set back a file's `mtime`, but not this time. */
  changedAt(): number | undefined {
    const times = this.#all().flatMap((file) => statSync(file, { throwIfNoEntry: false }) ?? []);
    return times.length === 0 ? undefined : Math.floor(Math.max(...times.map((it) => it.ctimeMs)));
  }

  /** Finishes a change that was decided. Throws when it cannot: the files could be a mix then. */
  finish(): void {
    try {
      const { files, drop } = this.#read();
      if (!files) return;
      replace(settingsFile(this.#dataDir), files.settings);
      this.#onStep("settings");
      if (files.providers) replace(providersFile(this.#dataDir), files.providers);
      this.#onStep("providers");
      replace(routingFile(this.#dataDir), files.routing);
      this.#onStep("routing");
      this.#write({ drop });
    } catch {
      // The error itself could quote a file.
      throw unfinished();
    }
  }

  /** Deletes the keys that no longer have a use. Call it when no run can need them. */
  dropKeys(): void {
    const { files, drop } = this.#read();
    if (files) return;
    if (drop.length > 0) {
      const named = [...loadProviders(providersFile(this.#dataDir)).values()];
      for (const ref of drop) {
        if (!named.some(({ secretRef }) => secretRef === ref)) this.#vault.delete(ref);
      }
    }
    rmSync(this.#rest, { force: true });
  }

  /**
   * Throws when the old setup stays, with nothing left of the new one. After it has returned, the new one counts, and
   * `finish` writes the files.
   */
  decide(
    files: NewFiles,
    key: { ref: string; secret: Redacted<string> } | undefined,
    drop: string[],
  ) {
    const { files: other, drop: before } = this.#read();
    // `finish` comes first. Someone else has put it there since.
    if (other) throw unfinished();
    try {
      if (key) {
        this.#write({ drop: [...before, key.ref] });
        this.#onStep("announced");
        this.#vault.set(key.ref, key.secret);
        this.#onStep("key");
      }
      this.#write({ files, drop: [...before, ...drop] });
    } catch (error) {
      if (this.#read().files) return;
      if (key) this.#vault.delete(key.ref);
      this.#write({ drop: before });
      throw error;
    }
    this.#onStep("decided");
  }

  #all(): string[] {
    return [settingsFile, providersFile, routingFile].map((file) => file(this.#dataDir));
  }

  #write(rest: Rest): void {
    if (rest.files || rest.drop.length > 0) replace(this.#rest, rest);
    else rmSync(this.#rest, { force: true });
  }

  /** Checks it like the files themselves: only hostd writes it, but any program of the user could. */
  #read(): Rest {
    if (!existsSync(this.#rest)) return { drop: [] };
    try {
      const { files, drop } = JSON.parse(readFileSync(this.#rest, "utf8"));
      if (!Array.isArray(drop) || !drop.every(isProviderKey)) {
        throw unfinished();
      }
      if (files === undefined) return { drop };
      const { settings, providers, routing } = files;
      if (!validate("model-routing", routing).ok) throw unfinished();
      return {
        files: {
          settings: settingsIn(settings),
          ...(providers !== undefined && {
            providers: Object.fromEntries(providersIn(providers)),
          }),
          routing,
        },
        drop,
      };
    } catch {
      throw unfinished();
    }
  }
}
