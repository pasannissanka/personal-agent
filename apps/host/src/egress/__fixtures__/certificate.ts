import { generateKeyPairSync, sign, X509Certificate } from "node:crypto";

/** A throwaway self-signed certificate. Built here because host code outside the launcher may not run `openssl`. */
export function certificate(name: string) {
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
