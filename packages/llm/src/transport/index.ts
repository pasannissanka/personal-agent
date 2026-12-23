import { isAbsolute } from "node:path";
import { LlmError } from "../errors";

/** The only base URL. `hn-host` is not a real host: every request goes to the socket. */
export const LLM_BASE_URL = "http://hn-host/llm/v1";
export const JOB_HEADER = "x-hn-job";
export const TIER_HEADER = "x-hn-tier";
export const RUN_HEADER = "x-hn-run";

/** Everything else is dropped: the OpenAI client adds a key, and organisation and custom headers from the environment. */
const SENT_HEADERS = ["accept", "content-type", JOB_HEADER, TIER_HEADER, RUN_HEADER];

/** A fetch that reaches only the host socket, whatever the URL says, and follows no redirect (C-03). */
export function socketFetch(socketPath: string) {
  // Bun takes an empty path, and Node any path, as "no socket" and would use TCP.
  if (!process.versions.bun || !isAbsolute(socketPath))
    throw new LlmError("llm.no_socket", "needs Bun and an absolute socket path");
  return (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const given = new Headers(init.headers);
    const headers = new Headers();
    for (const name of SENT_HEADERS) {
      const value = given.get(name);
      if (value !== null) headers.set(name, value);
    }
    return fetch(input, { ...init, headers, redirect: "error", unix: socketPath });
  };
}
