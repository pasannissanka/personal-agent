import { promises as dns, type LookupAddress } from "node:dns";
import { type ClientRequest, request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest, type RequestOptions } from "node:https";
import { BlockList, isIP } from "node:net";
import { Readable } from "node:stream";
import { type Dial, EgressError, type Outbound } from "./types";

export interface Limits {
  /** Milliseconds until the response must have begun, the lookup of the name included. */
  startMs: number;
  /** Milliseconds until its body must have ended. */
  totalMs: number;
}

export interface RemoteDialOptions {
  /** For tests. */
  limits?: Limits;
  /** For tests: every address of a host name. */
  resolve?: (host: string) => Promise<LookupAddress[]>;
  /** For tests: replaces `isPublic`. */
  isAllowed?: (address: string) => boolean;
  /** For tests: the certificate authority to trust. */
  ca?: string;
}

/** A model can think for minutes before its first byte. */
const IDLE_MS = 5 * 60_000;
const LIMITS: Limits = { startMs: IDLE_MS, totalMs: 30 * 60_000 };

const subnets = (family: "ipv4" | "ipv6", list: string): BlockList => {
  const blocks = new BlockList();
  for (const net of list.split(" ")) {
    const [address = "", prefix] = net.split("/");
    blocks.addSubnet(address, Number(prefix), family);
  }
  return blocks;
};

/** The IANA special-purpose registries: private, loopback, link-local, shared, documentation, multicast, reserved. */
const SPECIAL_V4 = subnets(
  "ipv4",
  "0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12 192.0.0.0/24 192.0.2.0/24 192.88.99.0/24 192.168.0.0/16 198.18.0.0/15 198.51.100.0/24 203.0.113.0/24 224.0.0.0/4 240.0.0.0/4",
);
/** Public IPv6 addresses are all in here, and forms that wrap an IPv4 address are not, but for Teredo and 6to4. */
const GLOBAL_V6 = subnets("ipv6", "2000::/3");
const SPECIAL_V6 = subnets("ipv6", "2001::/23 2001:db8::/32 2002::/16 3fff::/20");

/** True only for an address that belongs to the public internet. */
export function isPublic(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !SPECIAL_V4.check(address, "ipv4");
  if (family !== 6 || address.includes("%")) return false;
  return GLOBAL_V6.check(address, "ipv6") && !SPECIAL_V6.check(address, "ipv6");
}

const refused = () => new EgressError("egress.address_refused", "not a public https server");
const unreachable = () => new EgressError("egress.unreachable", "no response");

/** `onClose` hears when the connection is gone, whether or not there was a response. */
type Connect = (out: Outbound, onClose: () => void) => Promise<Response>;

/**
 * The same response, whose body fails at its end when it was cut. A body without a length ends when the connection
 * does, so one that broke off looks whole. When the server closes such a connection in good order, nobody can tell.
 */
function whole({ body, status, headers }: Response, isCut: () => boolean): Response {
  const end = new TransformStream<Uint8Array, Uint8Array>({
    flush() {
      if (isCut()) throw unreachable();
    },
  });
  return new Response(body?.pipeThrough(end), { status, headers });
}

/** Ends the request when it takes too long, however busy the server keeps the connection. */
function limited(limits: Limits, connect: Connect): Dial {
  return (out) =>
    new Promise((resolve, reject) => {
      const stop = new AbortController();
      const abort = () => {
        release();
        stop.abort();
        reject(unreachable());
      };
      const start = setTimeout(abort, limits.startMs);
      const total = setTimeout(abort, limits.totalMs);
      // A timer or listener that stays would keep the request in memory, its body included.
      const release = () => {
        clearTimeout(start);
        clearTimeout(total);
        out.signal?.removeEventListener("abort", abort);
      };
      if (out.signal?.aborted) return abort();
      out.signal?.addEventListener("abort", abort);
      connect({ ...out, signal: stop.signal }, release).then(
        (response) => {
          clearTimeout(start);
          resolve(response);
        },
        (error) => {
          release();
          reject(error);
        },
      );
    });
}

function toResponse(message: IncomingMessage): Response {
  const headers = new Headers();
  for (const [name, value] of Object.entries(message.headers)) {
    for (const v of [value ?? []].flat()) headers.append(name, v);
  }
  const status = message.statusCode ?? 0;
  const hasNoBody = status === 204 || status === 205 || status === 304;
  if (hasNoBody) message.resume();
  // Throws for a status that is not a final one.
  return new Response(hasNoBody ? null : (Readable.toWeb(message) as ReadableStream), {
    status,
    headers,
  });
}

type Client = (options: RequestOptions, onResponse: (r: IncomingMessage) => void) => ClientRequest;

function send(
  client: Client,
  address: RequestOptions,
  out: Outbound,
  onClose: () => void,
): Promise<Response> {
  const { method, url, headers, body, signal } = out;
  const path = `${url.pathname}${url.search}`;
  return new Promise((resolve, reject) => {
    // The original error can name the server (C-26).
    const fail = () => reject(unreachable());
    // Without an agent every request gets its own connection, so none skips the check of its address.
    const options = { ...address, path, method, headers, agent: false, ...(signal && { signal }) };
    let answer: IncomingMessage | undefined;
    let isBroken = false;
    try {
      const request = client(options, (message) => {
        answer = message;
        // After the response has begun, an error reaches the reader of its body.
        try {
          resolve(whole(toResponse(message), () => isBroken || signal?.aborted === true));
        } catch {
          request.destroy();
          fail();
        }
      });
      request.on("error", () => {
        // A connection may break after the last byte of the answer.
        isBroken = !answer?.complete;
        fail();
      });
      request.on("close", () => {
        onClose();
        fail();
      });
      request.setTimeout(IDLE_MS, () => request.destroy(unreachable()));
      request.end(body);
    } catch {
      fail();
    }
  });
}

/** Reaches https servers by name. It connects to an address that it has checked itself, on a fresh connection. */
export function remoteDial(options: RemoteDialOptions = {}): Dial {
  const { resolve = (host) => dns.lookup(host, { all: true }), isAllowed = isPublic, ca } = options;
  return limited(options.limits ?? LIMITS, async (out, onClose) => {
    const { protocol, hostname, port, username, password } = out.url;
    const isName = hostname !== "" && isIP(hostname) === 0 && !hostname.startsWith("[");
    if (protocol !== "https:" || !isName || username || password) throw refused();
    const addresses = await resolve(hostname).catch(() => {
      throw unreachable();
    });
    // The caller has its answer already when the lookup took too long.
    if (out.signal?.aborted) throw unreachable();
    const [first] = addresses;
    if (!first || !addresses.every(({ address }) => isAllowed(address))) throw refused();
    const address: RequestOptions = {
      host: hostname,
      port: port || 443,
      servername: hostname,
      // An environment variable could turn this off otherwise.
      rejectUnauthorized: true,
      // Not a second lookup, which could give another address (DNS rebinding).
      lookup: (_host, { all }, done) =>
        all ? done(null, addresses) : done(null, first.address, first.family),
      ...(ca && { ca }),
    };
    return send(httpsRequest, address, out, onClose);
  });
}

/** Reaches the host's own llama-server: plain http to one port on this machine, whatever the URL says. */
export function localDial(port: number, limits = LIMITS): Dial {
  return limited(limits, (out, onClose) =>
    send(httpRequest, { host: "127.0.0.1", port }, out, onClose),
  );
}
