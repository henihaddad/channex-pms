import { describe, expect, it } from "vitest";
import { deviceName, pushPayload, pushTarget } from "./index.js";

// the browser's side of the example in RFC 8291, section 5
const keys = {
  p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
};
const at = (endpoint: string) => ({ endpoint, expirationTime: null, keys });

describe("where a push message may go", () => {
  it("takes the push services of the browsers", () => {
    for (const endpoint of [
      "https://fcm.googleapis.com/fcm/send/abc:def",
      "https://updates.push.services.mozilla.com/wpush/v2/gAAAA",
      "https://web.push.apple.com/QGx",
      "https://db5p.notify.windows.com/w/?token=x",
    ])
      expect(pushTarget(at(endpoint))).toMatchObject({ endpoint, ...keys });
  });
  it("never posts to an address somebody made up", () => {
    for (const endpoint of [
      "http://fcm.googleapis.com/fcm/send/abc",
      "https://fcm.googleapis.com.evil.example/x",
      "https://evil.example/fcm.googleapis.com",
      "https://fcm.googleapis.com:8443/x",
      "https://user:pass@fcm.googleapis.com/x",
      "https://localhost/x",
      "https://169.254.169.254/latest/meta-data",
      "https://xpush.apple.com/x",
      "nonsense",
      "",
    ])
      expect(pushTarget(at(endpoint)), endpoint).toBeNull();
  });
  it("lets the installation's own address through when it is asked to, for tests", () => {
    const own = "http://localhost:3100";
    expect(pushTarget(at(`${own}/api/v1/test/push/1`), own)?.endpoint).toBe(
      `${own}/api/v1/test/push/1`,
    );
    expect(pushTarget(at("http://localhost:3101/x"), own)).toBeNull();
  });
  it("wants both keys, in their right length", () => {
    const e = "https://fcm.googleapis.com/fcm/send/a";
    expect(pushTarget({ endpoint: e })).toBeNull();
    expect(pushTarget({ endpoint: e, keys: { ...keys, auth: "short" } })).toBeNull();
    expect(pushTarget({ endpoint: e, keys: { ...keys, p256dh: "!".repeat(87) } })).toBeNull();
    expect(pushTarget({ endpoint: e, keys: { ...keys, auth: `${keys.auth}==` } })?.auth).toBe(
      keys.auth,
    );
    expect(pushTarget(null)).toBeNull();
    expect(pushTarget("x")).toBeNull();
  });
});

describe("what a push message says", () => {
  const push = {
    title: "Nouveau ménage : Alfama Loft",
    body: "ven. 8 janv., 11:00–15:00",
    path: "/n/0194",
    tag: "my_work:c1",
    urgent: false,
    count: 3,
    lang: "fr",
    at: "2027-01-05T09:00:00.000Z",
  };
  it("is one a phone can show without our service worker", () => {
    // the members the standard demands (push-api §3.3.1), with their types
    const p = pushPayload(push, "https://app.example.com/");
    expect(p).toMatchObject({
      web_push: 8030,
      app_badge: 3,
      notification: {
        title: push.title,
        body: push.body,
        navigate: "https://app.example.com/n/0194",
        lang: "fr",
        dir: "ltr",
        tag: "my_work:c1",
        timestamp: 1_799_139_600_000,
        requireInteraction: false,
      },
    });
    expect(pushPayload({ ...push, lang: "ar", urgent: true }, "https://a.example")).toMatchObject({
      notification: { dir: "rtl", requireInteraction: true },
    });
  });
});

describe("what a device is called", () => {
  it.each([
    [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1",
      "Safari · iPhone",
    ],
    [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
      "Safari · iPhone",
    ],
    [
      "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36",
      "Chrome · Android",
    ],
    [
      "Mozilla/5.0 (Linux; Android 14; SAMSUNG SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/27.0 Chrome/125.0.0.0 Mobile Safari/537.36",
      "Samsung Internet · Android",
    ],
    [
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0",
      "Edge · Windows",
    ],
    [
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:140.0) Gecko/20100101 Firefox/140.0",
      "Firefox · Mac",
    ],
    ["curl/8.0", "Browser"],
    ["", "Browser"],
  ])("%s", (ua, name) => {
    expect(deviceName(ua)).toBe(name);
  });
});
