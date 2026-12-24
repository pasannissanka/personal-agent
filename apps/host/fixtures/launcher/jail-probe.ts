// A stand-in for agentd, compiled and launched by src/launcher/jail.bun.test.ts. It runs inside the
// jail, says hello on its host socket (descriptor 4), and answers one message: which of the paths it
// was given can it read?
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

const socket = new Socket({ fd: 4, readable: true, writable: true });
const send = (message: unknown) => socket.write(`${JSON.stringify(message)}\n`);
let input = "";
socket.on("data", (chunk) => {
  input += String(chunk);
  if (!input.endsWith("\n")) return;
  const { paths } = JSON.parse(input) as { paths: string[] };
  send({ readable: paths.filter(canRead) });
});
send({ bun: process.versions.bun });
