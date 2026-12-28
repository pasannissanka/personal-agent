/** Last step of build.sh: adds the licence texts and the manifest to a folder that holds the programs. */
import { copyFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cargoParts, npmParts, partsOfLibraries, writeLicences } from "./licences";
import { listFiles, MANIFEST, type Manifest } from "./manifest";

const [folder = "", version = "", work = ""] = process.argv.slice(2);
const root = resolve(import.meta.dirname, "../../..");
const json = (file: string) => JSON.parse(readFileSync(file, "utf8"));

const lib = join(folder, "lib");
const libraries = existsSync(lib)
  ? readdirSync(lib, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map(({ name }) => name)
  : [];
const apps = { host: "hostd", agentd: "agentd" };
writeLicences(join(folder, "licences"), [
  ...Object.entries(apps).flatMap(([app, program]) => {
    const cwd = join(root, "apps", app);
    return npmParts(json(join(cwd, "dist", `${program}.meta.json`)), cwd);
  }),
  ...cargoParts(json(join(work, "cargo.json")), readFileSync(join(work, "tree.txt"), "utf8")),
  ...partsOfLibraries(libraries),
]);
for (const file of ["LICENSE", "NOTICE"]) copyFileSync(join(root, file), join(folder, file));

const manifest: Manifest = {
  format: 1,
  version,
  target: `${process.platform}-${process.arch}`,
  solver: libraries.length > 0 ? "cp-sat" : "skeleton",
  build: "unsigned test build",
  files: listFiles(folder),
};
writeFileSync(join(folder, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);
