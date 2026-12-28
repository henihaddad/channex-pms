import type { webcrypto } from "node:crypto";
import type { PushKey, PushMessage, PushOutcome, PushSender, PushTarget } from "@pms/core";

/**
 * Web Push with nothing but WebCrypto and fetch, so the Node worker and the Cloudflare one send
 * the same bytes: the message encrypted for one browser (RFC 8291, in the aes128gcm coding of
 * RFC 8188) and signed with this installation's key (VAPID, RFC 8292).
 */

const { subtle } = globalThis.crypto;
const P256 = { name: "ECDH", namedCurve: "P-256" } as const;
const text = new TextEncoder();

type Bytes = Uint8Array<ArrayBuffer>;
const toBytes = (base64url: string): Bytes => new Uint8Array(Buffer.from(base64url, "base64url"));
const toText = (bytes: Uint8Array | ArrayBuffer): string =>
  Buffer.from(bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes).toString("base64url");
const joined = (...parts: Uint8Array[]): Bytes => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

async function hkdf(salt: Bytes, secret: Bytes, info: Bytes, length: number): Promise<Bytes> {
  const key = await subtle.importKey("raw", secret, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(
    await subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, length * 8),
  );
}

/** A private key as WebCrypto takes it: the raw 32 bytes together with the public point they make. */
const privateJwk = (k: PushKey): webcrypto.JsonWebKey => {
  const point = toBytes(k.publicKey);
  return {
    kty: "EC",
    crv: "P-256",
    d: k.privateKey,
    x: toText(point.slice(1, 33)),
    y: toText(point.slice(33, 65)),
  };
};

async function newPair(): Promise<PushKey> {
  const pair = await subtle.generateKey(P256, true, ["deriveBits"]);
  const jwk = await subtle.exportKey("jwk", pair.privateKey);
  return {
    publicKey: toText(await subtle.exportKey("raw", pair.publicKey)),
    privateKey: jwk.d!,
  };
}

/** One record holds it all; the push services take 4096 bytes. */
const RECORD = 4096;
/** Header (86), the delimiter and the tag (17) come on top of the message. */
export const MAX_PAYLOAD = RECORD - 86 - 17;

/** The body of a push message. The salt and the sender's pair are new every time; tests give the ones of the RFC. */
export async function encryptPush(
  to: Pick<PushTarget, "p256dh" | "auth">,
  payload: string,
  fixed?: { salt: Bytes; sender: PushKey },
): Promise<Bytes> {
  const message = text.encode(payload);
  if (message.length > MAX_PAYLOAD) throw new RangeError("push message too long");
  const theirs = toBytes(to.p256dh);
  const sender = fixed?.sender ?? (await newPair());
  const salt = fixed?.salt ?? globalThis.crypto.getRandomValues(new Uint8Array(16));
  const ours = toBytes(sender.publicKey);
  const shared = new Uint8Array(
    await subtle.deriveBits(
      { name: "ECDH", public: await subtle.importKey("raw", theirs, P256, false, []) },
      await subtle.importKey("jwk", privateJwk(sender), P256, false, ["deriveBits"]),
      256,
    ),
  );
  const secret = await hkdf(
    toBytes(to.auth),
    shared,
    joined(text.encode("WebPush: info\0"), theirs, ours),
    32,
  );
  const key = await hkdf(salt, secret, text.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, secret, text.encode("Content-Encoding: nonce\0"), 12);
  const sealed = new Uint8Array(
    await subtle.encrypt(
      { name: "AES-GCM", iv: nonce },
      await subtle.importKey("raw", key, "AES-GCM", false, ["encrypt"]),
      // 0x02 closes the last record
      joined(message, new Uint8Array([2])),
    ),
  );
  const size = new Uint8Array(4);
  new DataView(size.buffer).setUint32(0, RECORD);
  return joined(salt, size, new Uint8Array([ours.length]), ours, sealed);
}

/** How long one signature stands for us: twelve hours, and no push service takes over a day. */
const SIGNED_FOR_MS = 12 * 3600_000;
/** A new one is written after six: Apple refuses senders who sign anew all the time. */
const SIGN_AGAIN_MS = 6 * 3600_000;

/** Who sends, proven to one push service for twelve hours (RFC 8292). */
export async function vapidHeader(
  endpoint: string,
  key: PushKey,
  o: { nowMs: number; contact: string },
): Promise<string> {
  const part = (x: object): string => toText(text.encode(JSON.stringify(x)));
  const unsigned = `${part({ typ: "JWT", alg: "ES256" })}.${part({
    aud: new URL(endpoint).origin,
    exp: Math.floor((o.nowMs + SIGNED_FOR_MS) / 1000),
    sub: o.contact,
  })}`;
  const signer = await subtle.importKey(
    "jwk",
    privateJwk(key),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const signature = await subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    signer,
    text.encode(unsigned),
  );
  return `vapid t=${unsigned}.${toText(signature)}, k=${key.publicKey}`;
}

/** What the push service's answer means for this browser. */
export const pushOutcome = (status: number): PushOutcome =>
  status >= 200 && status < 300
    ? "sent"
    : status === 404 || status === 410
      ? "gone"
      : status === 408 || status === 429 || status >= 500
        ? "later"
        : "refused";

/** `appUrl` tells a push service whom to ask about our messages; no person's address is given away. */
export function webPush(o: {
  appUrl: string;
  now?: () => number;
  fetch?: typeof globalThis.fetch;
}): PushSender {
  const now = o.now ?? Date.now;
  // called as a plain function: a Worker refuses its fetch when it is called as a method
  const post = (url: string, init: RequestInit): Promise<Response> =>
    (o.fetch ?? globalThis.fetch)(url, init);
  // one signature per push service and key, used for all its messages
  const signed = new Map<string, { atMs: number; header: string }>();
  const authorizationFor = async (endpoint: string, key: PushKey): Promise<string> => {
    const nowMs = now();
    const id = `${new URL(endpoint).origin} ${key.publicKey}`;
    const kept = signed.get(id);
    if (kept && nowMs >= kept.atMs && nowMs - kept.atMs < SIGN_AGAIN_MS) return kept.header;
    const header = await vapidHeader(endpoint, key, { nowMs, contact: o.appUrl });
    signed.set(id, { atMs: nowMs, header });
    return header;
  };
  return {
    newKey: newPair,
    async send(to: PushTarget, m: PushMessage, key: PushKey): Promise<PushOutcome> {
      const [body, authorization] = await Promise.all([
        encryptPush(to, m.payload),
        authorizationFor(to.endpoint, key),
      ]);
      try {
        const res = await post(to.endpoint, {
          method: "POST",
          headers: {
            authorization,
            "content-encoding": "aes128gcm",
            "content-type": "application/octet-stream",
            ttl: String(m.ttlSeconds),
            urgency: m.urgent ? "high" : "normal",
            ...(m.topic ? { topic: m.topic } : {}),
          },
          body,
          // an address is where a browser said it is: nobody may send us elsewhere
          redirect: "manual",
          signal: AbortSignal.timeout(10_000),
        });
        await res.body?.cancel();
        return pushOutcome(res.status);
      } catch {
        return "later";
      }
    },
  };
}
