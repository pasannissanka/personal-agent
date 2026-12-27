/** Run by `traffic.bun.test.ts`: sends back each line it gets on the host socket, and between them lines of its own. */
import { openHostSocket } from "./index";

const socket = openHostSocket();
let rest = "";
let own = 0;
const timer = setInterval(() => {
  for (let i = 0; i < 20 && own < 2000; i++) socket.write(`own ${own++}\n`);
}, 1);
socket.on("data", (chunk) => {
  const lines = (rest + String(chunk)).split("\n");
  rest = lines.pop() ?? "";
  for (const line of lines) socket.write(`${line}\n`);
});
socket.on("close", () => {
  clearInterval(timer);
  process.exit(0);
});
