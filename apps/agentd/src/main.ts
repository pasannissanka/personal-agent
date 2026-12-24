/**
 * The agentd process. hostd starts it through hn-jail with one socket and no stdio (C-06, C-07, C-09).
 * Exits with 0 when the host closes the socket.
 */
import { checkStartup, looksJailed } from "./startup";

function refuse(code: string, names: readonly string[] = []): never {
  console.error(["agentd does not start:", code, ...names].join(" "));
  process.exit(78);
}

const startup = checkStartup(process.env, looksJailed());
if (!startup.ok) refuse(startup.code, startup.names);
if (startup.unjailed) {
  console.error("!! HN_DEV_UNJAILED=1: agentd runs WITHOUT a sandbox. Development only. !!");
}

// Loaded only now: the SDK reads the environment as soon as it is imported.
const { startAgentd } = await import("./agentd");
const { HostSocketError, openHostSocket } = await import("./host-socket/index");
try {
  const code = await startAgentd(openHostSocket()).closed;
  if (code !== "host.closed") console.error(`agentd stops: ${code}`);
  process.exit(code === "host.closed" ? 0 : 70);
} catch (error) {
  refuse(error instanceof HostSocketError ? error.code : "agentd.internal");
}
