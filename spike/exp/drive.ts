import { spawn } from "node:child_process";
const [exp, child] = process.argv.slice(2) as [string, string];
for (const kind of ["pipe", "overlapped"]) for (const [prof, ui, mode] of [["none","no","stream"],["profile","no","stream"],["profile","no","socket"],["none","no","socket"],["profile","ui","socket"]]) {
  console.log(`\n=== fd4 ${kind}, ${prof}, ${ui}, ${mode}`);
  const p = spawn(exp, [prof!, ui!, child, mode!], { stdio: ["pipe", "pipe", "pipe", "pipe", kind as "pipe"] });
  p.on("error", (e) => console.log("spawn error", e));
  let out = "";
  p.stderr!.on("data", (d) => { out += d; });
  p.stdout!.on("data", (d) => { out += `OUT ${d}`; });
  const c = p.stdio[4] as import("node:stream").Duplex | null;
  c?.on("error", (e) => { out += `chan error ${e}\n`; });
  c?.on("data", (d) => { out += `HOST GOT ${d}\n`; if (String(d) === "hello") c.write("ping"); });
  const code = await new Promise((r) => { const t = setTimeout(() => { p.kill(); r("killed"); }, 20000); p.on("close", (x) => { clearTimeout(t); r(x); }); });
  console.log(out + "exit", code);
}
