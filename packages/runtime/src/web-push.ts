import type { webcrypto } from "node:crypto";
import {
  baseUrl,
  pushAddress,
  type PushMessage,
  type PushOutcome,
  type PushSender,
  type PushSubscriptionKeys,
} from "@pms/core";
import { DEV_MASTER_KEY, type Config } from "./config.js";
import type { Logger } from "./logger.js";

/**
 * Web push without a library (spec 09 §9.13): the message is encrypted for one browser (RFC 8291,
 * coding aes128gcm of RFC 8188) and our server names itself with a signed token (RFC 8292, VAPID).
 * WebCrypto only, so the same code runs on Node and on Workers. Push services see how long a
 * message is and for whom, never what it says.
 */
const { subtle } = globalThis.crypto;

const utf8 = new TextEncoder();
const b64 = (bytes: Uint8Array | ArrayBuffer): string =>
  Buffer.from(bytes as Uint8Array).toString("base64url");
const raw = (text: string): Uint8Array<ArrayBuffer> =>
  new Uint8Array(Buffer.from(text, "base64url"));

function joined(...parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

// ---- P-256 ------------------------------------------------------------------------------------

const P = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn;
const N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const GX = 0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296n;
const GY = 0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5n;

const mod = (a: bigint): bigint => ((a % P) + P) % P;
function inverse(a: bigint): bigint {
  let [x, y, u, v] = [mod(a), P, 1n, 0n];
  while (x > 1n) {
    const q = y / x;
    [x, y] = [y - q * x, x];
    [u, v] = [v - q * u, u];
  }
  return mod(u);
}
type Point = readonly [bigint, bigint] | null;
function plus(a: Point, b: Point): Point {
  if (!a) return b;
  if (!b) return a;
  if (a[0] === b[0] && mod(a[1] + b[1]) === 0n) return null;
  const slope =
    a[0] === b[0]
      ? mod((3n * a[0] * a[0] - 3n) * inverse(2n * a[1]))
      : mod((b[1] - a[1]) * inverse(b[0] - a[0]));
  const x = mod(slope * slope - a[0] - b[0]);
  return [x, mod(slope * (a[0] - x) - a[1])];
}

const bytes32 = (n: bigint): Uint8Array =>
  new Uint8Array(Buffer.from(n.toString(16).padStart(64, "0"), "hex"));
const number = (bytes: Uint8Array): bigint => BigInt(`0x${Buffer.from(bytes).toString("hex")}`);

/** The public point of a private key, uncompressed (65 bytes): WebCrypto does not work it out. */
export function publicPoint(privateKey: Uint8Array): Uint8Array {
  let [k, sum, step]: [bigint, Point, Point] = [number(privateKey), null, [GX, GY]];
  for (; k > 0n; k >>= 1n) {
    if (k & 1n) sum = plus(sum, step);
    step = plus(step, step);
  }
  if (!sum) throw new Error("no such key");
  return joined(new Uint8Array([4]), bytes32(sum[0]), bytes32(sum[1]));
}

const jwk = (privateKey: Uint8Array): webcrypto.JsonWebKey => {
  const point = publicPoint(privateKey);
  return {
    kty: "EC",
    crv: "P-256",
    d: b64(privateKey),
    x: b64(point.slice(1, 33)),
    y: b64(point.slice(33)),
    ext: true,
  };
};

// ---- the message (RFC 8291) ----------------------------------------------------------------------

async function hkdf(
  salt: Uint8Array<ArrayBuffer>,
  secret: Uint8Array<ArrayBuffer>,
  info: Uint8Array<ArrayBuffer>,
  length: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const key = await subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(
    await subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, length * 8),
  );
}

const RECORD = 4_096;
/** 4096 bytes less the header (86), the tag (16) and the byte that ends the text (§4). */
export const LARGEST_PUSH = RECORD - 86 - 16 - 1;

/**
 * One message for one browser. `once` pins the salt and our one-time key, for the RFC's own
 * example only. The text is filled up to a multiple of `block`, so that its length says little.
 */
export async function sealPush(
  text: Uint8Array,
  to: Pick<PushSubscriptionKeys, "p256dh" | "auth">,
  { block = 128, once }: { block?: number; once?: { salt: string; privateKey: string } } = {},
): Promise<Uint8Array<ArrayBuffer>> {
  if (text.length > LARGEST_PUSH) throw new RangeError("too long for a push message");
  const theirs = raw(to.p256dh);
  const curve = { name: "ECDH", namedCurve: "P-256" } as const;
  const own = once
    ? {
        key: await subtle.importKey("jwk", jwk(raw(once.privateKey)), curve, false, ["deriveBits"]),
        point: publicPoint(raw(once.privateKey)),
      }
    : await subtle.generateKey(curve, false, ["deriveBits"]).then(async (pair) => ({
        key: pair.privateKey,
        point: new Uint8Array(await subtle.exportKey("raw", pair.publicKey)),
      }));
  const shared = new Uint8Array(
    await subtle.deriveBits(
      { name: "ECDH", public: await subtle.importKey("raw", theirs, curve, false, []) },
      own.key,
      256,
    ),
  );
  const secret = await hkdf(
    raw(to.auth),
    shared,
    joined(utf8.encode("WebPush: info\0"), theirs, own.point),
    32,
  );
  const salt = once ? raw(once.salt) : globalThis.crypto.getRandomValues(new Uint8Array(16));
  const key = await hkdf(salt, secret, utf8.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, secret, utf8.encode("Content-Encoding: nonce\0"), 12);
  const filled = Math.min(LARGEST_PUSH, Math.ceil(text.length / block) * block);
  const plain = joined(text, new Uint8Array([2]), new Uint8Array(filled - text.length));
  const sealed = await subtle.encrypt(
    { name: "AES-GCM", iv: nonce },
    await subtle.importKey("raw", key, "AES-GCM", false, ["encrypt"]),
    plain,
  );
  const size = new Uint8Array(4);
  new DataView(size.buffer).setUint32(0, RECORD);
  return joined(salt, size, new Uint8Array([own.point.length]), own.point, new Uint8Array(sealed));
}

// ---- who sends it (RFC 8292) ---------------------------------------------------------------------

/**
 * The key our server signs with. It comes out of the master key an installation has anyway, so
 * notifications work without anything to set up, and web and worker agree on it. A key of one's
 * own (base64url, 32 bytes) goes before.
 */
export async function pushKey(masterKeyHex: string, own?: string): Promise<Uint8Array> {
  if (own) {
    const key = raw(own.trim());
    if (key.length !== 32) throw new Error("VAPID_PRIVATE_KEY must be 32 bytes, base64url");
    return key;
  }
  const seed = await hkdf(
    new Uint8Array(0),
    new Uint8Array(Buffer.from(masterKeyHex, "hex")),
    utf8.encode("otabridge web push signing key v1"),
    // more bytes than the key has, so that no key is likelier than another (FIPS 186-4, B.4.1)
    40,
  );
  return bytes32((number(seed) % (N - 1n)) + 1n);
}

/** Valid for half a day, used for a few hours: Apple asks not to renew it more than hourly. */
const TOKEN_HOURS = 12;
const REUSE_MS = 6 * 3_600_000;

export async function pushToken(
  privateKey: Uint8Array,
  claims: { aud: string; exp: number; sub: string },
): Promise<string> {
  const part = (value: object) => b64(utf8.encode(JSON.stringify(value)));
  const text = `${part({ typ: "JWT", alg: "ES256" })}.${part(claims)}`;
  const key = await subtle.importKey(
    "jwk",
    jwk(privateKey),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const signature = await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, utf8.encode(text));
  return `${text}.${b64(signature)}`;
}

// ---- sending ---------------------------------------------------------------------------------------

export interface WebPushOptions {
  masterKeyHex: string;
  /** `VAPID_PRIVATE_KEY`, when an installation brings its own. */
  privateKey?: string | undefined;
  /** Whom a push service writes to when something is wrong: a web or a mail address. */
  contact: string;
  log?: Logger;
  fetch?: typeof fetch;
  now?: () => number;
}

const ANSWER_MS = 10_000;

export function webPushSender(o: WebPushOptions): PushSender {
  const ask = o.fetch ?? fetch;
  const now = o.now ?? Date.now;
  let mine: Promise<{ key: Uint8Array; k: string }> | undefined;
  const keys = () =>
    (mine ??= pushKey(o.masterKeyHex, o.privateKey).then((key) => ({
      key,
      k: b64(publicPoint(key)),
    })));
  const tokens = new Map<string, { t: string; until: number }>();
  const tokenFor = async (aud: string): Promise<string> => {
    const kept = tokens.get(aud);
    if (kept && kept.until > now()) return kept.t;
    const exp = Math.floor(now() / 1_000) + TOKEN_HOURS * 3_600;
    const t = await pushToken((await keys()).key, { aud, exp, sub: o.contact });
    tokens.set(aud, { t, until: now() + REUSE_MS });
    return t;
  };
  return {
    publicKey: async () => (await keys()).k,
    async send(to: PushSubscriptionKeys, message: PushMessage): Promise<PushOutcome> {
      const address = pushAddress(to.endpoint);
      if (address === null) return "refused";
      const aud = new URL(address).origin;
      let res: Response;
      try {
        res = await ask(address, {
          method: "POST",
          headers: {
            authorization: `vapid t=${await tokenFor(aud)}, k=${(await keys()).k}`,
            "content-encoding": "aes128gcm",
            "content-type": "application/octet-stream",
            ttl: String(message.ttlSeconds),
            topic: message.topic,
            urgency: "high",
          },
          body: await sealPush(utf8.encode(message.body), to),
          // nowhere but where the list allows
          redirect: "manual",
          signal: AbortSignal.timeout(ANSWER_MS),
        });
      } catch (err) {
        o.log?.warn({ err: (err as Error).message, service: aud }, "push.unreachable");
        return "later";
      }
      if (res.ok) return "sent";
      if (res.status === 404 || res.status === 410) return "gone";
      const said = (await res.text().catch(() => "")).slice(0, 200);
      o.log?.warn({ status: res.status, service: aud, said }, "push.refused");
      return res.status === 429 || res.status >= 500 ? "later" : "refused";
    },
  };
}

/** Notifications to phones as this installation is set up; a test house brings its own `fetch`. */
export function selectPushSender(
  config: Config,
  log: Logger,
  answers?: WebPushOptions["fetch"],
): PushSender {
  const app = baseUrl(config.NEXT_PUBLIC_APP_URL);
  const from =
    config.MAIL_FROM.split(/[\s<>]+/).find((w) => w.includes("@")) ?? "no-reply@example.com";
  return webPushSender({
    masterKeyHex: config.PMS_MASTER_KEY ?? DEV_MASTER_KEY,
    privateKey: config.VAPID_PRIVATE_KEY,
    contact: app.startsWith("https://") ? app : `mailto:${from}`,
    log,
    ...(answers ? { fetch: answers } : {}),
  });
}
