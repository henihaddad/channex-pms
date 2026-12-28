import { describe, expect, it } from "vitest";
import type { PushTarget } from "@pms/core";
import { encryptPush, MAX_PAYLOAD, pushOutcome, vapidHeader, webPush } from "./push.js";

const b = (s: string) => new Uint8Array(Buffer.from(s, "base64url"));

// RFC 8291, section 5: every value of the worked example
const browser = {
  p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
};
const browserPrivate = "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94";
const sender = {
  publicKey:
    "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  privateKey: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
};
const salt = b("DGv6ra1nlYgDCS1FRnbzlw");
const words = "When I grow up, I want to be a watermelon";
const body =
  "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml" +
  "mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT" +
  "pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN";

/** What a browser does with a message: written from the RFC's receiving side, not from our code. */
async function opened(received: Uint8Array): Promise<string> {
  const { subtle } = globalThis.crypto;
  const theirs = received.slice(21, 21 + received[20]!);
  const mine = b(browser.p256dh);
  const priv = await subtle.importKey(
    "jwk",
    {
      kty: "EC",
      crv: "P-256",
      d: browserPrivate,
      x: Buffer.from(mine.slice(1, 33)).toString("base64url"),
      y: Buffer.from(mine.slice(33)).toString("base64url"),
    },
    { name: "ECDH", namedCurve: "P-256" },
    false,
    ["deriveBits"],
  );
  const pub = await subtle.importKey(
    "raw",
    theirs,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const hkdf = async (s: Uint8Array<ArrayBuffer>, k: ArrayBuffer, info: Buffer, n: number) =>
    subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt: s, info: new Uint8Array(info) },
      await subtle.importKey("raw", k, "HKDF", false, ["deriveBits"]),
      n * 8,
    );
  const shared = await subtle.deriveBits({ name: "ECDH", public: pub }, priv, 256);
  const ikm = await hkdf(
    b(browser.auth),
    shared,
    Buffer.concat([Buffer.from("WebPush: info\0"), mine, theirs]),
    32,
  );
  const s = new Uint8Array(received.slice(0, 16));
  const cek = await hkdf(s, ikm, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(s, ikm, Buffer.from("Content-Encoding: nonce\0"), 12);
  const plain = new Uint8Array(
    await subtle.decrypt(
      { name: "AES-GCM", iv: nonce },
      await subtle.importKey("raw", cek, "AES-GCM", false, ["decrypt"]),
      new Uint8Array(received.slice(21 + received[20]!)),
    ),
  );
  expect(plain.at(-1)).toBe(2);
  return Buffer.from(plain.slice(0, -1)).toString("utf8");
}

describe("web push encryption", () => {
  it("writes the very bytes of the example in RFC 8291", async () => {
    const out = await encryptPush(browser, words, { salt, sender });
    expect(Buffer.from(out).toString("base64url")).toBe(body);
  });

  it("is opened by the browser it is for, in any script, and differs every time", async () => {
    const m = "حجز جديد: كاميل، 4 ليالٍ 🏠";
    const [one, two] = [await encryptPush(browser, m), await encryptPush(browser, m)];
    expect(await opened(one)).toBe(m);
    expect(await opened(two)).toBe(m);
    expect(Buffer.from(one).equals(Buffer.from(two))).toBe(false);
  });

  it("stays within what the push services take", async () => {
    const full = await encryptPush(browser, "x".repeat(MAX_PAYLOAD));
    expect(full.length).toBe(4096);
    await expect(encryptPush(browser, "x".repeat(MAX_PAYLOAD + 1))).rejects.toThrow("too long");
  });
});

describe("the signature of the sender", () => {
  it("names the push service, ends within a day and is checked with the public key", async () => {
    const nowMs = Date.parse("2027-01-05T09:00:00Z");
    const h = await vapidHeader("https://fcm.googleapis.com/fcm/send/abc", sender, {
      nowMs,
      contact: "https://pms.example",
    });
    const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(h)!;
    expect(k).toBe(sender.publicKey);
    const [head, claims, sig] = jwt!.split(".");
    expect(JSON.parse(Buffer.from(head!, "base64url").toString())).toEqual({
      typ: "JWT",
      alg: "ES256",
    });
    expect(JSON.parse(Buffer.from(claims!, "base64url").toString())).toEqual({
      aud: "https://fcm.googleapis.com",
      exp: nowMs / 1000 + 12 * 3600,
      sub: "https://pms.example",
    });
    const key = await globalThis.crypto.subtle.importKey(
      "raw",
      b(k!),
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
    expect(
      await globalThis.crypto.subtle.verify(
        { name: "ECDSA", hash: "SHA-256" },
        key,
        b(sig!),
        new TextEncoder().encode(`${head!}.${claims!}`),
      ),
    ).toBe(true);
  });
});

describe("sending", () => {
  const to: PushTarget = { endpoint: "https://fcm.googleapis.com/fcm/send/abc", ...browser };
  const sent: Array<{ url: string; init: RequestInit }> = [];
  const push = (answer: () => Promise<Response>) =>
    webPush({
      appUrl: "https://pms.example",
      now: () => Date.parse("2027-01-05T09:00:00Z"),
      fetch: ((url: string, init: RequestInit) => {
        sent.push({ url, init });
        return answer();
      }) as typeof fetch,
    });

  it("posts the encrypted message with its headers, and never follows anybody elsewhere", async () => {
    const p = push(() => Promise.resolve(new Response(null, { status: 201 })));
    expect(
      await p.send(
        to,
        { payload: words, urgent: true, ttlSeconds: 3600, topic: "thread-1" },
        sender,
      ),
    ).toBe("sent");
    const { url, init } = sent.at(-1)!;
    expect(url).toBe(to.endpoint);
    expect(init).toMatchObject({ method: "POST", redirect: "manual" });
    expect(init.headers).toMatchObject({
      "content-encoding": "aes128gcm",
      ttl: "3600",
      urgency: "high",
      topic: "thread-1",
    });
    expect(await opened(init.body as Uint8Array)).toBe(words);
  });

  it("signs once for all messages to a push service, and again after six hours", async () => {
    let nowMs = Date.parse("2027-01-05T09:00:00Z");
    const used: string[] = [];
    const p = webPush({
      appUrl: "https://pms.example",
      now: () => nowMs,
      fetch: ((_url: string, init: RequestInit) => {
        used.push((init.headers as Record<string, string>).authorization!);
        return Promise.resolve(new Response(null, { status: 201 }));
      }) as typeof fetch,
    });
    const m = { payload: "x", urgent: false, ttlSeconds: 60 };
    const apple = { ...to, endpoint: "https://web.push.apple.com/QGx" };
    await p.send(to, m, sender);
    nowMs += 5 * 3600_000;
    await p.send({ ...to, endpoint: "https://fcm.googleapis.com/fcm/send/other" }, m, sender);
    await p.send(apple, m, sender);
    nowMs += 2 * 3600_000;
    await p.send(to, m, sender);
    expect(used[1]).toBe(used[0]);
    expect(used[2]).not.toBe(used[0]);
    expect(used[3]).not.toBe(used[0]);
  });

  it("reads the answers: taken, gone for good, later, never", async () => {
    expect([200, 201, 202].map(pushOutcome)).toEqual(["sent", "sent", "sent"]);
    expect([404, 410].map(pushOutcome)).toEqual(["gone", "gone"]);
    expect([408, 429, 500, 503].map(pushOutcome)).toEqual(["later", "later", "later", "later"]);
    expect([302, 400, 401, 403, 413].map(pushOutcome)).toEqual(Array(5).fill("refused"));
    const down = push(() => Promise.reject(new Error("no route")));
    expect(await down.send(to, { payload: "x", urgent: false, ttlSeconds: 60 }, sender)).toBe(
      "later",
    );
  });

  it("makes key pairs a browser can subscribe with", async () => {
    const p = push(() => Promise.resolve(new Response(null, { status: 201 })));
    const k = await p.newKey();
    expect(b(k.publicKey)).toHaveLength(65);
    expect(b(k.publicKey)[0]).toBe(4);
    expect(b(k.privateKey)).toHaveLength(32);
    expect(await p.send(to, { payload: "x", urgent: false, ttlSeconds: 60 }, k)).toBe("sent");
  });
});
