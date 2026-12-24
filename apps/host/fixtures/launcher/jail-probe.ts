// A stand-in for agentd, compiled and launched by src/launcher/jail.bun.test.ts. It runs inside the
// jail, says hello on its host socket (descriptor 4), and obeys one message: say which paths are
// readable, start copies of itself without end, or have a copy take all the memory it can.
import { spawn } from "node:child_process";
import { closeSync, openSync, readdirSync, statSync } from "node:fs";
import { Socket } from "node:net";

function canRead(path: string): boolean {
  try {
    if (statSync(path).isDirectory()) readdirSync(path);
    else closeSync(openSync(path, "r"));
    return true;
  } catch {
    return false;
  }
}

/** The jail lets the child execute only its own binary. Its stdio is already /dev/null. */
function copy(mode: "idle" | "hog") {
  try {
    spawn(process.execPath, [mode], { stdio: "inherit" }).on("error", () => {});
  } catch {
    // No more processes or threads are allowed.
  }
}

function serve() {
  const socket = new Socket({ fd: 4, readable: true, writable: true });
  const send = (message: unknown) => socket.write(`${JSON.stringify(message)}\n`);
  let input = "";
  socket.on("data", (chunk) => {
    input += String(chunk);
    if (!input.endsWith("\n")) return;
    const { paths, bomb, hog } = JSON.parse(input) as {
      paths?: string[];
      bomb?: boolean;
      hog?: boolean;
    };
    input = "";
    if (paths) send({ readable: paths.filter(canRead) });
    if (bomb) for (let i = 0; i < 1000; i++) copy("idle");
    // The copy is the biggest process: without memory.oom.group only it would die.
    if (hog) copy("hog");
  });
  send({ bun: process.versions.bun });
}

const mode = process.argv[2];
if (mode === "idle") {
  setInterval(() => {}, 1000);
} else if (mode === "hog") {
  // 2 GiB at most, so that a missing limit cannot take the machine down.
  const held: Buffer[] = [];
  while (held.length < 32) held.push(Buffer.alloc(64 * 1024 * 1024, 1));
  setInterval(() => held.length, 1000);
} else {
  serve();
}
