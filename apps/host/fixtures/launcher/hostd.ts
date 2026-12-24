// A stand-in for hostd, run by src/launcher/jail.bun.test.ts as a process of its own, so that it can
// be killed or put in a cgroup. It takes launch()'s options as JSON, launches on the first line of
// stdin, prints what happened, and stops the child on the second.
import { createInterface } from "node:readline";
import { type LaunchOptions, launch } from "../../src/launcher/index";

const options = JSON.parse(process.argv[2] ?? "") as LaunchOptions;
const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
await lines.next();
try {
  const child = await launch(options);
  process.stdout.write(`${JSON.stringify({ started: true })}\n`);
  await lines.next();
  await child.stop();
} catch (error) {
  const { code } = error as { code?: string };
  process.stdout.write(`${JSON.stringify({ code: code ?? String(error) })}\n`);
}
process.exit(0);
