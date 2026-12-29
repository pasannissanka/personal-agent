// The hostd process, which is also `hn`. Not imported by tests.
import { dirname } from "node:path";
import { runCli } from "./cli/index";
import { selfTest } from "./store/self-test";
import { checkFiles, installedVersion, StartMarks } from "./update/index";

const args = process.argv.slice(2);
if (args[0] === "self-test") {
  // The starter asks this of a new version before its first start (ADR-0054). It opens no data of the user.
  await checkFiles(dirname(process.execPath));
  await selfTest();
  console.log("hostd self-test: ok");
} else {
  const stop = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => stop.abort());
  const version = installedVersion(process.execPath);
  const io = {
    env: process.env,
    out: console.log,
    err: console.error,
    stop: stop.signal,
    ...(version && { marks: new StartMarks(version) }),
  };
  process.exit(await runCli(args, io));
}
