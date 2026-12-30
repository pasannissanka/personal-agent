/**
 * Prepares what Tauri's bundler packs: the node bundle, the scripts and the settings of the package (ADR-0054).
 *   bun installer/stage.ts <node bundle> <folder with cargo.json, tree.txt and web.js.map> <new folder> <folder of the programs>
 * It writes `tauri.json` in the new folder. The app's own tauri.conf.json stays free of it, because a plain build of
 * the app has no node bundle.
 */
import * as fs from "node:fs";
import { join, resolve } from "node:path";
import { cargoParts, npmParts, pageInputs, writeLicences } from "../bundle/licences";
import { differences, MANIFEST, type Manifest } from "../bundle/manifest";

const here = resolve(import.meta.dirname, "..");
const repo = resolve(here, "../..");
export const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

/** The script with the parts that it takes in. A part is a file of this package. */
export function script(file: string, version: string): string {
  const read = (path: string) => fs.readFileSync(join(here, path), "utf8");
  const text = read(file)
    .replace(/^@INCLUDE (.+)@$/gm, (_, part) => read(part).trimEnd())
    .replaceAll("@VERSION@", version);
  if (/@[A-Z]+[ @]/.test(text)) throw new Error(`${file} has a part that nobody filled in`);
  return text;
}

/** `built` tells which crates the app holds, as in bundle/build.sh, and which files its page. `programs` has the starter of Windows and its hn. */
export function stage(bundle: string, built: string, out: string, programs: string) {
  const manifest: Manifest = JSON.parse(fs.readFileSync(join(bundle, MANIFEST), "utf8"));
  const { version } = manifest;
  // It becomes a part of paths and scripts.
  if (!VERSION.test(version) || version.endsWith(".tmp")) throw new Error("not a version");
  const wrong = differences(bundle, manifest);
  if (wrong.length > 0) throw new Error(`the bundle is not whole: ${wrong.join(", ")}`);
  fs.rmSync(out, { recursive: true, force: true });

  const node = join(out, "node", version);
  // Without the link `hn`: Tauri would pack hostd twice.
  fs.cpSync(bundle, node, {
    recursive: true,
    filter: (path) => !fs.lstatSync(path).isSymbolicLink(),
  });
  const read = (file: string) => fs.readFileSync(join(built, file), "utf8");
  writeLicences(join(out, "licences"), [
    ...cargoParts(JSON.parse(read("cargo.json")), read("tree.txt")),
    ...npmParts(pageInputs(JSON.parse(read("web.js.map"))), repo),
  ]);
  const config = manifest.target.startsWith("win32")
    ? windows(out, programs)
    : linux(out, version, manifest);
  const all = {
    version,
    bundle: {
      active: true,
      publisher: "Home Node",
      category: "Utility",
      license: "Apache-2.0",
      copyright: "Apache License 2.0",
      shortDescription: "Personal agent node (unsigned test build)",
      longDescription: "Your own agents on your own machine.\nThis is an unsigned test build.",
      ...config,
    },
  };
  fs.writeFileSync(join(out, "tauri.json"), `${JSON.stringify(all, null, 2)}\n`);
}

function linux(out: string, version: string, manifest: Manifest) {
  const list = fs.readFileSync(join(out, "node", version, MANIFEST));
  const files = manifest.files.flatMap((file) =>
    "sha256" in file ? [`${file.sha256}  ${file.path}\n`] : [],
  );
  files.push(`${new Bun.CryptoHasher("sha256").update(list).digest("hex")}  ${MANIFEST}\n`);
  const sums = join(out, "sums");
  fs.writeFileSync(sums, files.join(""));
  for (const name of ["preinst", "postinst", "prerm", "postrm"]) {
    fs.writeFileSync(join(out, name), script(`installer/linux/${name}.sh`, version));
  }
  const root = "/usr/lib/homenode";
  // An executable file stays one in the package.
  fs.copyFileSync(join(here, "service/linux/start.sh"), join(out, "start"));
  fs.chmodSync(join(out, "start"), 0o755);
  return {
    linux: {
      deb: {
        section: "utils",
        // build.sh packs it once more.
        compression: { type: "none" },
        // hn-jail runs bubblewrap, systemd starts hostd, and the node key is in the keyring behind libsecret.
        depends: ["bubblewrap", "systemd", "dbus-user-session", "libsecret-1-0"],
        // The app installs an update with it. A server has no app that would ask.
        recommends: ["pkexec | policykit-1"],
        files: {
          [`${root}/package/${version}`]: join(out, "node", version),
          [`${root}/package/${version}.sha256`]: sums,
          [`${root}/package/apparmor`]: join(here, "service/linux/apparmor"),
          [`${root}/start`]: join(out, "start"),
          "/usr/share/doc/home-node/licences": join(out, "licences"),
          "/usr/lib/systemd/user/homenode.service": join(here, "service/linux/homenode.service"),
        },
        preInstallScript: join(out, "preinst"),
        postInstallScript: join(out, "postinst"),
        preRemoveScript: join(out, "prerm"),
        postRemoveScript: join(out, "postrm"),
      },
    },
  };
}

function windows(out: string, programs: string) {
  for (const program of ["hn-starter.exe", "hn.exe"]) {
    fs.copyFileSync(join(programs, program), join(out, "node", program));
  }
  fs.copyFileSync(join(here, "service/windows/install.ps1"), join(out, "node", "install.ps1"));
  const folder = (name: string) => `${join(out, name).replaceAll("\\", "/")}/`;
  return {
    resources: { [folder("node")]: "node/", [folder("licences")]: "licences/" },
    windows: {
      allowDowngrades: false,
      nsis: {
        installMode: "currentUser",
        languages: ["English"],
        installerHooks: join(here, "installer/windows/hooks.nsh"),
      },
    },
  };
}

if (import.meta.main) {
  const [bundle = "", built = "", out = "", programs = ""] = process.argv.slice(2);
  stage(resolve(bundle), resolve(built), resolve(out), resolve(programs));
}
