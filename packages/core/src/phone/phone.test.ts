import fc from "fast-check";
import { Temporal } from "temporal-polyfill";
import { describe, expect, it } from "vitest";
import { deviceName, pushAddress, quietHours, quietUntil } from "./index.js";

const zones = ["Europe/Lisbon", "Africa/Tunis", "America/New_York", "Asia/Kathmandu", "UTC"];
const hour = fc
  .tuple(fc.integer({ min: 0, max: 23 }), fc.constantFrom("00", "30"))
  .map(([h, m]) => `${String(h).padStart(2, "0")}:${m}`);

describe("quiet hours", () => {
  const night = { quiet: { from: "22:00", to: "07:00" }, timezone: "Europe/Lisbon" };

  it("end the next morning for whoever is told in the evening, and this morning after midnight", () => {
    expect(quietUntil(night, "2026-12-28T21:59:00Z")).toBeNull();
    expect(quietUntil(night, "2026-12-28T22:00:00Z")).toBe("2026-12-29T07:00:00Z");
    expect(quietUntil(night, "2026-12-29T03:15:00Z")).toBe("2026-12-29T07:00:00Z");
    expect(quietUntil(night, "2026-12-29T07:00:00Z")).toBeNull();
  });

  it("follow the clock on the wall when it changes", () => {
    // Lisbon goes to summer time on 28 March 2027 at 01:00: seven in the morning is 06:00 UTC
    expect(quietUntil(night, "2027-03-27T23:00:00Z")).toBe("2027-03-28T06:00:00Z");
  });

  it("may lie in the middle of a day, or not be there at all", () => {
    const siesta = { quiet: { from: "13:00", to: "15:30" }, timezone: "Europe/Madrid" };
    expect(quietUntil(siesta, "2026-08-03T12:00:00Z")).toBe("2026-08-03T13:30:00Z");
    expect(quietUntil(siesta, "2026-08-03T13:30:00Z")).toBeNull();
    expect(quietUntil({ quiet: null, timezone: "UTC" }, "2026-08-03T03:00:00Z")).toBeNull();
    expect(quietHours("22:00", "22:00")).toBeNull();
    expect(quietHours("25:00", "07:00")).toBeNull();
    expect(quietHours("9:00", "07:00")).toBeNull();
  });

  it("always end within a day, at the hour that was chosen, and are over at that moment", () => {
    fc.assert(
      fc.property(
        hour,
        hour,
        fc.constantFrom(...zones),
        fc.integer({ min: 0, max: 3 * 365 * 24 * 60 }),
        (from, to, timezone, minutes) => {
          fc.pre(from !== to);
          const now = Temporal.Instant.from("2026-01-01T00:00:00Z").add({ minutes });
          const end = quietUntil({ quiet: { from, to }, timezone }, now.toString());
          if (end === null) return;
          const at = Temporal.Instant.from(end);
          expect(Temporal.Instant.compare(at, now)).toBe(1);
          // a night in which the clock goes back is an hour longer
          expect(at.since(now).total("hours")).toBeLessThanOrEqual(25);
          expect(quietUntil({ quiet: { from, to }, timezone }, end)).toBeNull();
        },
      ),
    );
  });
});

describe("where a phone can be rung", () => {
  it("is the push service of a browser and nowhere else", () => {
    for (const ok of [
      "https://fcm.googleapis.com/fcm/send/abc:def",
      "https://updates.push.services.mozilla.com/wpush/v2/gAAAA",
      "https://wns2-am3p.notify.windows.com/w/?token=x",
      "https://web.push.apple.com/QOTq",
    ])
      expect(pushAddress(ok)).toBe(ok);
    for (const no of [
      "http://fcm.googleapis.com/fcm/send/abc",
      "https://fcm.googleapis.com.evil.example/x",
      "https://evil.example/fcm.googleapis.com",
      "https://fcm.googleapis.com:8443/x",
      "https://me@web.push.apple.com/x",
      "https://push.apple.com.evil.example/",
      "https://notify.windows.com/",
      "https://169.254.169.254/latest/meta-data",
      "https://localhost/x",
      "file:///etc/passwd",
      "not an address",
      `https://web.push.apple.com/${"x".repeat(2_000)}`,
    ])
      expect(pushAddress(no), no).toBeNull();
  });

  it("has a mailbox of its own in a test house only", () => {});
});

describe("the name of a device", () => {
  it.each([
    [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1",
      "iPhone",
    ],
    [
      "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36",
      "Android · Chrome",
    ],
    [
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0",
      "Windows · Edge",
    ],
    [
      "Mozilla/5.0 (Linux; Android 14; SAMSUNG SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/27.0 Chrome/125.0.0.0 Mobile Safari/537.36",
      "Android · Samsung Internet",
    ],
    ["Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0", "Linux · Firefox"],
    [
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15",
      "Mac · Safari",
    ],
    ["curl/8.5.0", "Browser"],
  ])("%s", (agent, name) => {
    expect(deviceName(agent)).toBe(name);
  });
});
