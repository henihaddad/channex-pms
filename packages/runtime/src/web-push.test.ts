import type { webcrypto } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  LARGEST_PUSH,
  publicPoint,
  pushKey,
  pushToken,
  sealPush,
  webPushSender,
} from "./web-push.js";

const { subtle } = globalThis.crypto;
const raw = (text: string) => new Uint8Array(Buffer.from(text, "base64url"));
const b64 = (bytes: Uint8Array | ArrayBuffer) =>
  Buffer.from(bytes as Uint8Array).toString("base64url");
const text = (s: string) => new TextEncoder().encode(s);

/** RFC 8291, section 5 and appendix A. */
const RFC = {
  plain: "When I grow up, I want to be a watermelon",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
  phonePrivate: "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94",
  phonePublic:
    "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  ourPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  ourPublic:
    "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  header:
    "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  sealed: "8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ",
};

/** What a browser does with a message: the other half of RFC 8291, written apart from ours. */
async function opened(
  body: Uint8Array,
  phone: { key: webcrypto.CryptoKey; point: Uint8Array; auth: string },
) {
  const hkdf = async (salt: Uint8Array, secret: Uint8Array, info: Uint8Array, bits: number) =>
    new Uint8Array(
      await subtle.deriveBits(
        { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(salt), info: new Uint8Array(info) },
        await subtle.importKey("raw", new Uint8Array(secret), "HKDF", false, ["deriveBits"]),
        bits,
      ),
    );
  const [salt, server] = [body.slice(0, 16), body.slice(21, 86)];
  const shared = await subtle.deriveBits(
    {
      name: "ECDH",
      public: await subtle.importKey(
        "raw",
        server,
        { name: "ECDH", namedCurve: "P-256" },
        false,
        [],
      ),
    },
    phone.key,
    256,
  );
  const info = Buffer.concat([text("WebPush: info\0"), phone.point, server]);
  const secret = await hkdf(raw(phone.auth), new Uint8Array(shared), info, 256);
  const key = await hkdf(salt, secret, text("Content-Encoding: aes128gcm\0"), 128);
  const iv = await hkdf(salt, secret, text("Content-Encoding: nonce\0"), 96);
  const plain = new Uint8Array(
    await subtle.decrypt(
      { name: "AES-GCM", iv },
      await subtle.importKey("raw", key, "AES-GCM", false, ["decrypt"]),
      body.slice(86),
    ),
  );
  const end = plain.findLastIndex((b) => b !== 0);
  expect(plain[end]).toBe(2);
  return new TextDecoder().decode(plain.slice(0, end));
}

async function phone() {
  const pair = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ]);
  const point = new Uint8Array(await subtle.exportKey("raw", pair.publicKey));
  return { key: pair.privateKey, point, p256dh: b64(point), auth: RFC.auth };
}

describe("a message for one browser (RFC 8291)", () => {
  it("is, byte for byte, the example of the standard", async () => {
    const body = await sealPush(
      text(RFC.plain),
      { p256dh: RFC.phonePublic, auth: RFC.auth },
      { block: 1, once: { salt: RFC.salt, privateKey: RFC.ourPrivate } },
    );
    expect(b64(body.slice(0, 86))).toBe(RFC.header);
    expect(b64(body.slice(86))).toBe(RFC.sealed);
  });

  it("works out the public half of a key", () => {
    expect(b64(publicPoint(raw(RFC.ourPrivate)))).toBe(RFC.ourPublic);
    expect(b64(publicPoint(raw(RFC.phonePrivate)))).toBe(RFC.phonePublic);
  });

  it("opens on the phone it is for, and hides how long it was", async () => {
    const to = await phone();
    const words = ["", "a", "x".repeat(127), "x".repeat(128), "هل يوجد موقف؟ 🅿️", "é".repeat(900)];
    for (const said of words) {
      const body = await sealPush(text(said), to);
      expect((body.length - 86 - 16 - 1) % 128).toBe(0);
      expect(await opened(body, to)).toBe(said);
    }
  });

  it("fits what a push service takes, and refuses what does not", async () => {
    const to = await phone();
    const most = await sealPush(new Uint8Array(LARGEST_PUSH).fill(97), to);
    expect(most.length).toBe(4_096);
    await expect(sealPush(new Uint8Array(LARGEST_PUSH + 1), to)).rejects.toThrow("too long");
  });
});

describe("who sends it (RFC 8292)", () => {
  it("is told by a token that our public key checks", async () => {
    const key = await pushKey("0f".repeat(32));
    const claims = {
      aud: "https://push.example.net",
      exp: 1_453_523_768,
      sub: "mailto:a@example.com",
    };
    const token = await pushToken(key, claims);
    const [header, body, signature] = token.split(".");
    expect(JSON.parse(Buffer.from(header!, "base64url").toString())).toEqual({
      typ: "JWT",
      alg: "ES256",
    });
    expect(JSON.parse(Buffer.from(body!, "base64url").toString())).toEqual(claims);
    const checks = await subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      await subtle.importKey(
        "raw",
        new Uint8Array(publicPoint(key)),
        { name: "ECDSA", namedCurve: "P-256" },
        false,
        ["verify"],
      ),
      raw(signature!),
      text(`${header!}.${body!}`),
    );
    expect(checks).toBe(true);
  });

  it("has a key that follows from the installation's own, unless one is given", async () => {
    const [a, again, b] = await Promise.all(["0f", "0f", "1e"].map((x) => pushKey(x.repeat(32))));
    expect(b64(a!)).toBe(b64(again!));
    expect(b64(a!)).not.toBe(b64(b!));
    expect(b64(await pushKey("0f".repeat(32), RFC.ourPrivate))).toBe(RFC.ourPrivate);
    await expect(pushKey("0f".repeat(32), "short")).rejects.toThrow("32 bytes");
  });
});

describe("sending", () => {
  const message = { body: '{"a":1}', topic: "t", ttlSeconds: 60 };

  function house(answer: () => Promise<Response>) {
    const calls: { url: string; init: RequestInit }[] = [];
    let at = Date.parse("2026-12-28T10:00:00Z");
    const sender = webPushSender({
      masterKeyHex: "0f".repeat(32),
      contact: "https://pms.example",
      now: () => at,
      fetch: ((url: string, init: RequestInit) => {
        calls.push({ url, init });
        return answer();
      }) as unknown as typeof fetch,
    });
    return { sender, calls, later: (hours: number) => (at += hours * 3_600_000) };
  }

  it("knocks at the push service with what the standards ask for", async () => {
    const h = house(() => Promise.resolve(new Response(null, { status: 201 })));
    const to = { ...(await phone()), endpoint: "https://web.push.apple.com/QOTq" };
    expect(await h.sender.send(to, message)).toBe("sent");
    const { url, init } = h.calls[0]!;
    const headers = init.headers as Record<string, string>;
    expect(url).toBe(to.endpoint);
    expect(headers).toMatchObject({
      "content-encoding": "aes128gcm",
      ttl: "60",
      topic: "t",
      urgency: "high",
    });
    const [, t, k] = /^vapid t=([\w.-]+), k=([\w-]+)$/.exec(headers.authorization!)!;
    expect(k).toBe(await h.sender.publicKey());
    const claims = JSON.parse(Buffer.from(t!.split(".")[1]!, "base64url").toString()) as object;
    expect(claims).toEqual({
      aud: "https://web.push.apple.com",
      exp: Date.parse("2026-12-28T22:00:00Z") / 1000,
      sub: "https://pms.example",
    });
    expect(await opened(init.body as unknown as Uint8Array, to)).toBe('{"a":1}');
  });

  it("uses a token for some hours and then makes a new one", async () => {
    const h = house(() => Promise.resolve(new Response(null, { status: 201 })));
    const to = { ...(await phone()), endpoint: "https://fcm.googleapis.com/fcm/send/x" };
    await h.sender.send(to, message);
    h.later(5);
    await h.sender.send(to, message);
    h.later(2);
    await h.sender.send(to, message);
    const said = h.calls.map((c) => (c.init.headers as Record<string, string>).authorization);
    expect(said[0]).toBe(said[1]);
    expect(said[0]).not.toBe(said[2]);
  });

  it("knows a phone that is gone from a service that is busy", async () => {
    const to = { ...(await phone()), endpoint: "https://fcm.googleapis.com/fcm/send/x" };
    const answers: [number, string][] = [
      [201, "sent"],
      [404, "gone"],
      [410, "gone"],
      [429, "later"],
      [503, "later"],
      [403, "refused"],
      [413, "refused"],
      [307, "refused"],
    ];
    for (const [status, outcome] of answers) {
      const h = house(() =>
        Promise.resolve(new Response(status === 201 ? null : "why", { status })),
      );
      expect(await h.sender.send(to, message), String(status)).toBe(outcome);
    }
    const down = house(() => Promise.reject(new Error("no route")));
    expect(await down.sender.send(to, message)).toBe("later");
  });

  it("never knocks anywhere else", async () => {
    const h = house(() => Promise.resolve(new Response(null, { status: 201 })));
    const to = { ...(await phone()), endpoint: "https://169.254.169.254/latest" };
    expect(await h.sender.send(to, message)).toBe("refused");
    expect(h.calls).toHaveLength(0);
  });
});
