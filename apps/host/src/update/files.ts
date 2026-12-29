import { createHash } from "node:crypto";
import { createReadStream, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";

/** Compares the installed files with the list of the bundle. A folder without one, as in development, is not checked. */
export async function checkFiles(folder: string): Promise<void> {
  const list = join(folder, "manifest.json");
  if (!existsSync(list)) return;
  // The bundle made it, and only the installer writes here.
  const { files } = JSON.parse(readFileSync(list, "utf8")) as {
    files: { path: string; sha256?: string }[];
  };
  for (const { path, sha256 } of files) {
    // A link has no hash.
    if (sha256 === undefined) continue;
    const hash = createHash("sha256");
    await pipeline(createReadStream(join(folder, path)), hash);
    if (hash.digest("hex") !== sha256) throw new Error(`damaged: ${path}`);
  }
}
