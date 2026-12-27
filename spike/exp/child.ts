import * as fs from "node:fs";
import * as net from "node:net";
const say = (...a: unknown[]) => fs.writeSync(2, `[child] ${a.join(" ")}\n`);
say("runs", Bun.version, process.argv.slice(2).join());
say("env", Object.entries(process.env).map(([k, v]) => `${k}=${v}`).join("|"));
let kind = "";
try { const s = fs.fstatSync(4); say("fstat4 fifo", s.isFIFO(), "socket", s.isSocket()); } catch (e) { say("fstat4", e); }
const mode = process.argv.includes("socket") ? "socket" : "stream";
try {
  if (mode === "socket") {
    const s = new net.Socket({ fd: 4, readable: true, writable: true } as never);
    s.on("error", (e) => { say("socket error", e); process.exit(3); });
    s.on("data", (d) => { say("socket got", d); s.write(`echo ${d}`, () => setTimeout(() => process.exit(0), 200)); });
    s.write("hello");
  } else {
    const r = fs.createReadStream("", { fd: 4 }); 
    r.on("error", (e) => { say("read error", e); process.exit(3); });
    r.on("data", (d) => { say("stream got", d); fs.write(4, `echo ${d}`, (e) => { say("written", e); setTimeout(() => process.exit(0), 200); }); });
    fs.write(4, "hello", (e) => say("first write", e));
  }
} catch (e) { say("threw", e); process.exit(4); }
setTimeout(() => { say("timeout"); process.exit(5); }, 5000);
