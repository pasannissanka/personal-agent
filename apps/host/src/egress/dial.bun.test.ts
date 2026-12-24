import { afterEach, describe, expect, it } from "bun:test";
import { generateKeyPairSync, sign, X509Certificate } from "node:crypto";
import type { LookupAddress } from "node:dns";
import { createServer as createHttp, type RequestListener, type Server } from "node:http";
import { createServer as createHttps } from "node:https";
import { type AddressInfo, createServer as createNet, type Socket } from "node:net";
import { createServer as createTls } from "node:tls";
import { isPublic, localDial, type RemoteDialOptions, remoteDial } from "./dial";
import { type Dial, EgressError } from "./index";

/** A throwaway self-signed certificate. Built here because host code outside the launcher may not run `openssl`. */
function certificate(name: string) {
  const der = (tag: number, ...parts: (Buffer | string | number[])[]) => {
    const body = Buffer.concat(parts.map((p) => Buffer.from(p as string)));
    const n = body.length;
    const length = n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255];
    return Buffer.concat([Buffer.from([tag, ...length]), body]);
  };
  const oid = (...bytes: number[]) => der(0x06, bytes);
  const extension = (id: Buffer, value: Buffer) => der(0x30, id, der(0x04, value));
  const keys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const algorithm = der(0x30, oid(0x2a, 0x86, 0x48, 0xce, 0x3d, 4, 3, 2));
  const subject = der(0x30, der(0x31, der(0x30, oid(0x55, 4, 3), der(0x0c, name))));
  const tbs = der(
    0x30,
    der(0xa0, der(0x02, [2])),
    der(0x02, [1]),
    algorithm,
    subject,
    der(0x30, der(0x17, "200101000000Z"), der(0x17, "491231235959Z")),
    subject,
    keys.publicKey.export({ type: "spki", format: "der" }),
    der(
      0xa3,
      der(
        0x30,
        extension(oid(0x55, 0x1d, 0x11), der(0x30, der(0x82, name))),
        extension(oid(0x55, 0x1d, 0x13), der(0x30, der(0x01, [0xff]))),
      ),
    ),
  );
  const signature = der(0x03, [0], sign("sha256", tbs, keys.privateKey));
  return {
    cert: new X509Certificate(der(0x30, tbs, algorithm, signature)).toString(),
    key: keys.privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
}

const HOST = "good.example.com";
const tls = certificate(HOST);
const servers: Server[] = [];
const environment = { ...process.env };
afterEach(() => {
  for (const name of ["NODE_TLS_REJECT_UNAUTHORIZED", "HTTPS_PROXY", "https_proxy"]) {
    if (environment[name] === undefined) delete process.env[name];
    else process.env[name] = environment[name];
  }
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    s.close();
  }
});

async function listen(server: Server) {
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return (server.address() as AddressInfo).port;
}

async function https(handler: RequestListener = (_, res) => res.end("ok")) {
  const server = createHttps(tls, handler);
  const seen = { connections: 0 };
  server.on("secureConnection", () => seen.connections++);
  return { port: await listen(server), seen };
}

const v4 = (...addresses: string[]): LookupAddress[] =>
  addresses.map((address) => ({ address, family: 4 }));
const dialer = (over: RemoteDialOptions = {}) =>
  remoteDial({
    resolve: async () => v4("127.0.0.1"),
    isAllowed: (address) => address === "127.0.0.1",
    ca: tls.cert,
    ...over,
  });
const get = (dial: Dial, url: string, signal?: AbortSignal) =>
  dial({ method: "GET", url: new URL(url), headers: {}, ...(signal && { signal }) });
const failure = async (work: () => Promise<unknown>, code: EgressError["code"]) => {
  const error = await work().then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(EgressError);
  expect((error as EgressError).code).toBe(code);
  expect((error as EgressError).message).not.toMatch(/example|127\.|10\.0|::1|8\.8/);
};

describe("isPublic", () => {
  it.each(["8.8.8.8", "1.1.1.1", "172.32.0.1", "2606:4700::1111"])("%s is public", (address) => {
    expect(isPublic(address)).toBe(true);
  });

  it.each([
    "10.0.0.1",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "100.64.0.1",
    "100.127.255.255",
    "0.0.0.0",
    "0.1.2.3",
    "192.0.0.1",
    "192.0.2.1",
    "198.18.0.1",
    "198.19.255.255",
    "198.51.100.1",
    "203.0.113.1",
    "224.0.0.1",
    "240.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "fc00::1",
    "fd12:3456::1",
    "fe80::1",
    "ff02::1",
    "::ffff:10.0.0.1",
    "::ffff:8.8.8.8",
    "64:ff9b::808:808",
    "2001:db8::1",
    "2001::1",
    "2002:808:808::1",
    "good.example.com",
    "",
  ])("%j is not", (address) => {
    expect(isPublic(address)).toBe(false);
  });
});

describe("remoteDial before it connects", () => {
  it.each([
    ["a private address", ["10.0.0.1"]],
    ["loopback", ["127.0.0.1"]],
    ["no address", []],
  ])("C-03 gateway rejects private IPs and DNS rebinding: %s", async (_, addresses) => {
    const dial = remoteDial({ resolve: async () => v4(...addresses) });
    await failure(() => get(dial, `https://${HOST}/`), "egress.address_refused");
  });

  it("C-03 gateway rejects private IPs and DNS rebinding: one bad address among good", async () => {
    const server = await https();
    const dial = dialer({ resolve: async () => v4("127.0.0.1", "10.0.0.1") });
    const url = `https://${HOST}:${server.port}/`;
    await failure(() => get(dial, url), "egress.address_refused");
    expect(server.seen.connections).toBe(0);
  });

  const withUser = new URL(`https://${HOST}/`);
  withUser.username = "persona";
  withUser.password = "synthetic";
  it.each([
    `http://${HOST}/`,
    "https://127.0.0.1/",
    "https://8.8.8.8/",
    "https://[::1]/",
    "https://[2606:4700::1111]/",
    "https://2130706433/",
    "https://0x7f.1/",
    withUser.href,
  ])("refuses %s without resolving", async (url) => {
    let asked = 0;
    const resolve = async () => {
      asked++;
      return v4("127.0.0.1");
    };
    const dial = dialer({ resolve, isAllowed: () => true });
    await failure(() => get(dial, url), "egress.address_refused");
    expect(asked).toBe(0);
  });

  it("a resolver error is egress.unreachable", async () => {
    const dial = dialer({ resolve: () => Promise.reject(new Error(`ENOTFOUND ${HOST}`)) });
    await failure(() => get(dial, `https://${HOST}/`), "egress.unreachable");
  });
});

describe("remoteDial over TLS", () => {
  it("C-03 gateway rejects private IPs and DNS rebinding: resolves and connects each time", async () => {
    const server = await https();
    let asked = 0;
    const dial = dialer({ resolve: async () => v4(asked++ === 0 ? "127.0.0.1" : "10.0.0.1") });
    const url = `https://${HOST}:${server.port}/`;
    expect(await (await get(dial, url)).text()).toBe("ok");
    expect(asked).toBe(1);
    await failure(() => get(dial, url), "egress.address_refused");
    expect(asked).toBe(2);
    expect(server.seen.connections).toBe(1);
  });

  it("uses a fresh connection for every request", async () => {
    const server = await https();
    const dial = dialer();
    for (const _ of [1, 2]) await (await get(dial, `https://${HOST}:${server.port}/`)).text();
    expect(server.seen.connections).toBe(2);
  });

  it("sends method, path, headers and body", async () => {
    let got = "";
    const server = await https(async (req, res) => {
      got = `${req.method} ${req.url} ${req.headers.host} ${req.headers["x-test"]} `;
      for await (const chunk of req) got += chunk;
      res.end();
    });
    const url = new URL(`https://${HOST}:${server.port}/v1/x?a=1`);
    const body = new TextEncoder().encode("synthetic");
    await dialer()({ method: "POST", url, headers: { "x-test": "yes" }, body });
    expect(got).toBe(`POST /v1/x?a=1 ${HOST}:${server.port} yes synthetic`);
  });

  it.each([
    ["a certificate for another name", "other.example.com", {}, undefined],
    ["a certificate that is not trusted", HOST, { ca: certificate(HOST).cert }, undefined],
    ["another name with TLS checks off", "other.example.com", {}, "0"],
  ])("refuses %s", async (_, name, over, unchecked) => {
    const server = await https();
    if (unchecked) process.env.NODE_TLS_REJECT_UNAUTHORIZED = unchecked;
    const url = `https://${name}:${server.port}/`;
    await failure(() => get(dialer(over), url), "egress.unreachable");
  });

  it("ignores HTTPS_PROXY", async () => {
    const server = await https();
    process.env.HTTPS_PROXY = process.env.https_proxy = "http://127.0.0.1:9";
    const response = await get(dialer(), `https://${HOST}:${server.port}/`);
    expect(await response.text()).toBe("ok");
  });

  it("returns a redirect and does not follow it", async () => {
    const paths: unknown[] = [];
    const server = await https((req, res) => {
      paths.push(req.url);
      res.writeHead(302, { location: "/next" }).end();
    });
    const response = await get(dialer(), `https://${HOST}:${server.port}/`);
    expect(response.status).toBe(302);
    expect(paths).toEqual(["/"]);
  });

  it("gives chunks as they are sent, and fails the body when the connection breaks", async () => {
    let cut = () => {};
    const server = await https((_, res) => {
      res.write("one");
      cut = () => res.socket?.destroy();
    });
    const response = await get(dialer(), `https://${HOST}:${server.port}/`);
    const reader = response.body?.getReader();
    expect(new TextDecoder().decode((await reader?.read())?.value)).toBe("one");
    cut();
    await expect((async () => reader?.read())()).rejects.toThrow();
  });

  it.each(["before", "after"])("abort %s the headers destroys the connection", async (when) => {
    const closed = Promise.withResolvers<void>();
    const arrived = Promise.withResolvers<void>();
    const server = await https((req, res) => {
      req.socket.on("close", () => closed.resolve());
      if (when === "after") res.write("one");
      arrived.resolve();
    });
    const abort = new AbortController();
    const pending = get(dialer(), `https://${HOST}:${server.port}/`, abort.signal);
    if (when === "before") {
      const outcome = expect(pending).rejects.toBeInstanceOf(EgressError);
      await arrived.promise;
      abort.abort();
      await outcome;
    } else {
      const body = (await pending).text();
      abort.abort();
      await expect(body).rejects.toThrow();
    }
    await closed.promise;
  });
});

describe("localDial", () => {
  it("sends to 127.0.0.1 on its port whatever host the URL names", async () => {
    const paths: unknown[] = [];
    const port = await listen(
      createHttp((req, res) => {
        paths.push(req.url);
        res.end("ok");
      }),
    );
    const response = await get(localDial(port), "https://api.example.com/v1/x");
    expect(await response.text()).toBe("ok");
    expect(paths).toEqual(["/v1/x"]);
  });

  it("an unused port is egress.unreachable", async () => {
    const server = createHttp();
    const port = await listen(server);
    await new Promise((done) => server.close(done));
    await failure(() => get(localDial(port), "http://127.0.0.1/"), "egress.unreachable");
  });
});

/** Rejects when the work is still pending, so that a missing limit fails the test instead of hanging it. */
const soon = <T>(work: Promise<T>): Promise<T> =>
  Promise.race([
    work,
    Bun.sleep(1500).then(() => {
      throw new Error("still pending");
    }),
  ]);
const limits = { startMs: 200, totalMs: 600 };
const isUnreachable = { code: "egress.unreachable" };

describe.each(["remoteDial", "localDial"])("%s limits", (kind) => {
  const isRemote = kind === "remoteDial";
  const open = (port: number, over = limits, signal?: AbortSignal) =>
    get(
      isRemote ? dialer({ limits: over }) : localDial(port, over),
      `https://${HOST}:${port}/`,
      signal,
    );
  const serve = async (handler: RequestListener) => {
    const server = isRemote ? createHttps(tls, handler) : createHttp(handler);
    const seen = { connections: 0 };
    server.on("connection", () => seen.connections++);
    return { port: await listen(server), seen };
  };

  it.each(["never answers", "trickles header bytes"])(
    "a server that %s is unreachable at startMs",
    async (how) => {
      const sockets: Socket[] = [];
      const onSocket = (socket: Socket) => {
        sockets.push(socket);
        socket.on("error", () => {});
        if (how === "never answers") return;
        socket.write("HTTP/1.1 200 OK\r\nx-slow: ");
        const drip = setInterval(() => socket.write("a"), 30);
        socket.on("close", () => clearInterval(drip));
      };
      const server = isRemote ? createTls(tls, onSocket) : createNet(onSocket);
      server.listen(0, "127.0.0.1");
      await new Promise((done) => server.once("listening", done));
      const began = performance.now();
      try {
        const work = open((server.address() as AddressInfo).port);
        await expect(soon(work)).rejects.toMatchObject(isUnreachable);
        expect(performance.now() - began).toBeGreaterThan(limits.startMs - 20);
        expect(performance.now() - began).toBeLessThan(limits.totalMs);
      } finally {
        for (const socket of sockets) socket.destroy();
        server.close();
      }
    },
  );

  it("a body that trickles for ever fails at totalMs and closes its connection", async () => {
    const closed = Promise.withResolvers<void>();
    const server = await serve((req, res) => {
      const drip = setInterval(() => res.write("a"), 30);
      req.socket.on("close", () => {
        clearInterval(drip);
        closed.resolve();
      });
    });
    const began = performance.now();
    const response = await soon(open(server.port));
    await expect(soon(response.text())).rejects.not.toThrow("still pending");
    expect(performance.now() - began).toBeGreaterThan(limits.totalMs - 20);
    await soon(closed.promise);
  });

  it.each(["goes silent", "is still sending"])(
    "C-26 a body that ends with its connection and is cut at totalMs is an error: the server %s",
    async (how) => {
      const sockets: Socket[] = [];
      // No content-length and no chunks: only the end of the connection says that the body is over.
      const onSocket = (socket: Socket) => {
        sockets.push(socket);
        socket.on("error", () => {});
        socket.once("data", () => {
          socket.write("HTTP/1.1 200 OK\r\nconnection: close\r\n\r\nabc");
          if (how === "goes silent") return;
          const drip = setInterval(() => socket.write("a"), 30);
          socket.on("close", () => clearInterval(drip));
        });
      };
      const server = isRemote ? createTls(tls, onSocket) : createNet(onSocket);
      server.listen(0, "127.0.0.1");
      await new Promise((done) => server.once("listening", done));
      try {
        const response = await soon(open((server.address() as AddressInfo).port));
        await expect(soon(response.text())).rejects.not.toThrow("still pending");
      } finally {
        for (const socket of sockets) socket.destroy();
        server.close();
      }
    },
  );

  it.each([
    ["C-26 a body that ends with its connection is an error when", "", false],
    ["a body that has its whole length stays whole when", "content-length: 3\r\n", true],
  ])("%s the server resets the connection", async (_, length, isWhole) => {
    const sent = Promise.withResolvers<Socket>();
    const onSocket = (socket: Socket) => {
      socket.on("error", () => {});
      socket.once("data", () => {
        socket.write(`HTTP/1.1 200 OK\r\nconnection: close\r\n${length}\r\nabc`);
        sent.resolve(socket);
      });
    };
    // The socket under TLS is reset too, so that nothing says goodbye first.
    const raw: Socket[] = [];
    const server = isRemote ? createTls(tls, onSocket) : createNet(onSocket);
    server.on("connection", (socket: Socket) => raw.push(socket));
    server.listen(0, "127.0.0.1");
    await new Promise((done) => server.once("listening", done));
    try {
      const response = await soon(open((server.address() as AddressInfo).port));
      const socket = await sent.promise;
      await Bun.sleep(50);
      (raw[0] ?? socket).resetAndDestroy();
      await Bun.sleep(50);
      const text = soon(response.text());
      if (isWhole) expect(await text).toBe("abc");
      else await expect(text).rejects.toMatchObject(isUnreachable);
    } finally {
      for (const socket of raw) socket.destroy();
      server.close();
    }
  });

  it("an answer that starts within startMs and ends after it is whole", async () => {
    const server = await serve((_, res) => {
      res.write("one");
      setTimeout(() => res.end("two"), 350);
    });
    expect(await (await open(server.port)).text()).toBe("onetwo");
  });

  it("a signal that is already aborted rejects without a connection", async () => {
    const server = await serve((_, res) => res.end("ok"));
    const work = open(server.port, limits, AbortSignal.abort());
    await expect(soon(work)).rejects.toBeInstanceOf(EgressError);
    await Bun.sleep(50);
    expect(server.seen.connections).toBe(0);
  });
});

describe("remoteDial with a lookup that never settles", () => {
  const stuck = () => new Promise<LookupAddress[]>(() => {});
  const url = `https://${HOST}/`;

  it("rejects at startMs", async () => {
    const work = get(dialer({ resolve: stuck, limits }), url);
    await expect(soon(work)).rejects.toMatchObject(isUnreachable);
  });

  it("rejects at once when the signal aborts", async () => {
    const abort = new AbortController();
    const long = { startMs: 60_000, totalMs: 60_000 };
    const work = get(dialer({ resolve: stuck, limits: long }), url, abort.signal);
    abort.abort();
    await expect(soon(work)).rejects.toMatchObject(isUnreachable);
  });

  it("shares one lookup among the requests for a name, and holds up no other name", async () => {
    const pending: ReturnType<typeof Promise.withResolvers<LookupAddress[]>>[] = [];
    const asked: string[] = [];
    const resolve = (host: string) => {
      asked.push(host);
      const lookup = Promise.withResolvers<LookupAddress[]>();
      pending.push(lookup);
      return lookup.promise;
    };
    const dial = dialer({ resolve });
    for (let i = 0; i < 50; i++) {
      const abort = new AbortController();
      const work = get(dial, url, abort.signal);
      abort.abort();
      await expect(soon(work)).rejects.toMatchObject(isUnreachable);
    }
    const code = (work: Promise<Response>) =>
      work.then(
        () => "ok",
        (error: EgressError) => error.code,
      );
    const waiting = Promise.all([code(get(dial, url)), code(get(dial, url))]);
    const other = get(dial, "https://other.example.com/");
    expect(asked).toEqual([HOST, "other.example.com"]);

    pending[1]?.resolve(v4("10.0.0.1"));
    await expect(soon(other)).rejects.toMatchObject({ code: "egress.address_refused" });
    // Each request checks the shared answer itself.
    pending[0]?.resolve(v4("10.0.0.1"));
    expect(await soon(waiting)).toEqual(["egress.address_refused", "egress.address_refused"]);
    const next = get(dial, url);
    expect(asked).toHaveLength(3);
    pending[2]?.reject(new Error("synthetic"));
    await expect(soon(next)).rejects.toMatchObject(isUnreachable);
  });

  it("looks a name up again after a resolver that throws at once", async () => {
    let calls = 0;
    const resolve = () => {
      calls++;
      throw new Error("synthetic");
    };
    const dial = dialer({ resolve });
    for (let i = 0; i < 2; i++) {
      await expect(soon(get(dial, url))).rejects.toMatchObject(isUnreachable);
    }
    expect(calls).toBe(2);
  });
});

describe("localDial with the default limits", () => {
  /** Bytes of buffers that are still held. */
  const held = async () => {
    Bun.gc(true);
    await Bun.sleep(100);
    Bun.gc(true);
    return process.memoryUsage().arrayBuffers;
  };

  it.each(["are answered", "fail"])(
    "C-03 a finished call leaves nothing behind: calls that %s",
    async (how) => {
      const server = createHttp((req, res) => req.resume().on("end", () => res.end("ok")));
      const port = await listen(server);
      if (how === "fail") await new Promise((done) => server.close(done));
      const dial = localDial(port);
      const { signal } = new AbortController();
      const url = new URL("http://127.0.0.1/");
      const call = () =>
        dial({ method: "POST", url, headers: {}, body: new Uint8Array(4 << 20).fill(1), signal })
          .then((response) => response.text())
          .catch((error: EgressError) => error.code);
      const expected = how === "fail" ? "egress.unreachable" : "ok";
      expect(await call()).toBe(expected);
      const before = await held();
      for (let i = 0; i < 30; i++) expect(await call()).toBe(expected);
      expect((await held()) - before).toBeLessThan(60e6);
    },
    30_000,
  );
});
