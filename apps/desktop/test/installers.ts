// The two installers that a test gets in one folder: a version and the one after it.
import * as fs from "node:fs";
import { resolve } from "node:path";

const NAME = /^home-node_(.+)_(?:amd64|arm64|x64)_unsigned-test-build(?:\.deb|_setup\.exe)$/;

/** Fails when a file name does not say that this is an unsigned test build. */
export function installersIn(folder: string) {
  const found = fs.readdirSync(folder).map((name) => {
    const version = NAME.exec(name)?.[1];
    if (!version) throw new Error(`${name} does not say what it is`);
    return { version, path: resolve(folder, name) };
  });
  const [older, newer, ...more] = found.sort((a, b) => Bun.semver.order(a.version, b.version));
  if (!older || !newer || more.length > 0) throw new Error(`not two installers in ${folder}`);
  return { older, newer };
}
