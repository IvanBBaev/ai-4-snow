// A self-signed TLS certificate made in memory with node:crypto, for local test servers: no
// openssl, nothing committed. ECDSA P-256 with SHA-256, valid from an hour ago for a day.
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { isIP } from "node:net";

function length(n) {
  if (n < 0x80) return Buffer.from([n]);
  const bytes = [];
  for (let rest = n; rest > 0; rest >>= 8) bytes.unshift(rest & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

/** One DER element: tag, length, contents. */
const der = (tag, ...parts) => {
  const body = Buffer.concat(parts.map((part) => (typeof part === "string" ? Buffer.from(part) : part)));
  return Buffer.concat([Buffer.from([tag]), length(body.length), body]);
};
const sequence = (...parts) => der(0x30, ...parts);

function oid(dotted) {
  const [a, b, ...rest] = dotted.split(".").map(Number);
  const bytes = [40 * a + b];
  for (const arc of rest) {
    const groups = [arc & 0x7f];
    for (let value = arc >> 7; value > 0; value >>= 7) groups.unshift(0x80 | (value & 0x7f));
    bytes.push(...groups);
  }
  return der(0x06, Buffer.from(bytes));
}

function utcTime(date) {
  const text = date.toISOString().replace(/[-:T]/g, "").slice(2, 14);
  return der(0x17, `${text}Z`);
}

function ipBytes(ip) {
  if (isIP(ip) === 4) return Buffer.from(ip.split(".").map(Number));
  const [head, tail = ""] = ip.split("::");
  const words = (part) => (part ? part.split(":").map((word) => Number.parseInt(word, 16)) : []);
  const left = words(head);
  const right = words(tail);
  const all = ip.includes("::") ? [...left, ...Array(8 - left.length - right.length).fill(0), ...right] : left;
  return Buffer.from(all.flatMap((word) => [word >> 8, word & 0xff]));
}

/**
 * A certificate for `names` (host names and IP addresses, all in subjectAltName; the first is the
 * common name) with its key, both PEM.
 */
export function selfSigned(names) {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const ecdsaSha256 = sequence(oid("1.2.840.10045.4.3.2"));
  const name = sequence(der(0x31, sequence(oid("2.5.4.3"), der(0x0c, names[0]))));
  const altNames = names.map((entry) => (isIP(entry) ? der(0x87, ipBytes(entry)) : der(0x82, entry)));
  const now = Date.now();
  const serial = randomBytes(8);
  // A positive INTEGER in minimal DER: the first byte 0x01-0x7f.
  serial[0] = (serial[0] & 0x7f) | 0x01;
  const tbs = sequence(
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, serial),
    ecdsaSha256,
    name,
    sequence(utcTime(new Date(now - 3_600_000)), utcTime(new Date(now + 86_400_000))),
    name,
    publicKey.export({ type: "spki", format: "der" }),
    der(0xa3, sequence(sequence(oid("2.5.29.17"), der(0x04, sequence(...altNames))))),
  );
  const signature = sign("sha256", tbs, privateKey);
  const certificate = sequence(tbs, ecdsaSha256, der(0x03, Buffer.from([0]), signature));
  const base64 = certificate.toString("base64").replace(/.{1,64}/g, "$&\n");
  return { key: privateKey.export({ type: "pkcs8", format: "pem" }), cert: `-----BEGIN CERTIFICATE-----\n${base64}-----END CERTIFICATE-----\n` };
}
