/** Whether agentd may start. Checked before anything else is loaded. Constraints: C-01, C-07. */
import { existsSync, readdirSync } from "node:fs";

export type Environment = Readonly<Record<string, string | undefined>>;

export type StartupResult =
  | { ok: true; unjailed: boolean }
  | {
      ok: false;
      code: "agentd.unjailed" | "agentd.unjailed_in_ci" | "agentd.secret_in_env";
      /** Names of the variables that look like secrets. Never their values (C-21). */
      names?: string[];
    };

/**
 * Whether this process looks like a child of hn-jail: on Linux the jail has no /proc and no /etc, and on Windows an
 * AppContainer may not list the system drive, which every user may. This catches a start by mistake. It is always false on
 * macOS, where hn-jail starts nothing yet. It is not the boundary: that is the launcher, which starts agentd only through
 * hn-jail (C-06).
 */
export function looksJailed(): boolean {
  if (process.platform === "win32")
    return !canList(`${(process.env.SystemRoot ?? "C:").slice(0, 2)}\\`);
  return process.platform === "linux" && !["/proc/self", "/etc"].some((path) => existsSync(path));
}

/** False only when Windows denies it: any other failure says nothing about a jail. */
function canList(dir: string): boolean {
  try {
    readdirSync(dir);
    return true;
  } catch (error) {
    return !["EPERM", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "");
  }
}

/** A net for mistakes, not a proof: hn-jail passes only LANG and TZ. It refuses too much rather than too little. */
const SECRET_NAME = [
  /token(?!iz)|secret|passw|passphrase|credential|bearer|webhook|sshpass|pgpass|api_?key|private_?key/i,
  // The ways to a keychain and to an SSH agent.
  /keyring|keychain|^dbus_session_bus_address$|^ssh_auth_sock$/i,
  /(?:^|_)(?:keys?|auth|pass|pat|jwt|cookie|dsn)(?:_|$)|keys?$|_pwd$/i,
];
const SECRET_VALUE = [
  /-----BEGIN [A-Z ]*PRIVATE KEY/,
  /\beyJ[\w-]+\.[\w-]+\./,
  /\b(?:sk-|[sr]k_live_|gh[a-z]_|github_pat_|glpat-|xox[a-z]-|npm_|hf_|AKIA|ASIA|ya29\.|AIza)[\w-]{8}/,
  /:\/\/[^\s@]*:[^\s@]+@/,
];

/**
 * - HN_DEV_UNJAILED=1 allows a start without a jail (C-07). It is refused, jailed or not, when CI is set and is not
 *   "false". No other value of it allows anything.
 * - A variable whose name or value looks like a secret stops every start, the development one too (C-01).
 */
export function checkStartup(env: Environment, jailed: boolean): StartupResult {
  const dev = env.HN_DEV_UNJAILED === "1";
  if (dev && env.CI && env.CI !== "false") return { ok: false, code: "agentd.unjailed_in_ci" };
  if (!jailed && !dev) return { ok: false, code: "agentd.unjailed" };
  const names = Object.entries(env).flatMap(([name, value]) =>
    value &&
    (SECRET_NAME.some((shape) => shape.test(name)) ||
      SECRET_VALUE.some((shape) => shape.test(value)))
      ? [name]
      : [],
  );
  if (names.length > 0) return { ok: false, code: "agentd.secret_in_env", names };
  return { ok: true, unjailed: !jailed };
}
