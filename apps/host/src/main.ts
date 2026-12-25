// The hostd process, which is also `hn`. Not imported by tests.
import { runCli } from "./cli/index";
import { selfTest } from "./store/self-test";

const args = process.argv.slice(2);
if (args[0] === "self-test") {
  await selfTest();
  console.log("hostd self-test: ok");
} else {
  const stop = new AbortController();
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => stop.abort());
  const io = { env: process.env, out: console.log, err: console.error, stop: stop.signal };
  process.exit(await runCli(args, io));
}
