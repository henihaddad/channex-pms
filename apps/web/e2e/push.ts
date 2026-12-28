import { createDecipheriv, createECDH, hkdfSync, randomBytes } from "node:crypto";
import { expect, type APIRequestContext, type BrowserContext, type Page } from "@playwright/test";

/** A notification as the app sent it: the words, and where a tap leads. */
export interface Pushed {
  app_badge: number;
  notification: { title: string; body: string; navigate: string; tag: string; lang: string };
}

/** A phone of somebody's: what the app sent it, and what its screen shows. */
export interface Phone {
  received(): Promise<Pushed[]>;
  /** Hands a message to the service worker, as the push service does while the app is closed. */
  deliver(page: Page, message: Pushed): Promise<void>;
  /** What stands on the screen, the page being open again. */
  shown(page: Page): Promise<string[]>;
  /** A finger on the one that stands there. */
  tap(page: Page): Promise<void>;
}

/**
 * Notifications without a push service: this browser gives an address of the test server as its
 * own, with keys made here, so what the app sends can be read the way only this browser could
 * (RFC 8291). Before the first page is opened; the spec needs `channel: "chromium"`, because the
 * small headless browser refuses every notification.
 */
export async function withPhone(
  context: BrowserContext,
  request: APIRequestContext,
  origin: string,
  device: string,
): Promise<Phone> {
  await context.grantPermissions(["notifications"], { origin });
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = randomBytes(16);
  await context.addInitScript(
    (k) => {
      const KEPT = "test.push";
      const subscription = (key: number[]) => ({
        endpoint: `${location.origin}/api/v1/test/push?device=${k.device}`,
        expirationTime: null,
        options: { userVisibleOnly: true, applicationServerKey: Uint8Array.from(key).buffer },
        toJSON: () => ({
          endpoint: `${location.origin}/api/v1/test/push?device=${k.device}`,
          expirationTime: null,
          keys: { p256dh: k.p256dh, auth: k.auth },
        }),
        unsubscribe: async () => {
          localStorage.removeItem(KEPT);
          return true;
        },
      });
      Object.assign(PushManager.prototype, {
        subscribe: async (o: { applicationServerKey: Uint8Array<ArrayBuffer> }) => {
          const key = [...new Uint8Array(o.applicationServerKey)];
          localStorage.setItem(KEPT, JSON.stringify(key));
          return subscription(key);
        },
        getSubscription: async () => {
          const key = localStorage.getItem(KEPT);
          return key ? subscription(JSON.parse(key) as number[]) : null;
        },
      });
    },
    { device, p256dh: ecdh.getPublicKey("base64url"), auth: auth.toString("base64url") },
  );

  const read = (sealed: string): Pushed => {
    const body = Buffer.from(sealed, "base64url");
    const salt = body.subarray(0, 16);
    const server = body.subarray(21, 21 + body[20]!);
    const text = body.subarray(21 + body[20]!);
    const hkdf = (key: Buffer, by: Buffer, info: Buffer, length: number) =>
      Buffer.from(hkdfSync("sha256", key, by, info, length));
    const about = (what: string) => Buffer.from(`${what}\0`);
    const key = hkdf(
      ecdh.computeSecret(server),
      auth,
      Buffer.concat([about("WebPush: info"), ecdh.getPublicKey(), server]),
      32,
    );
    const open = createDecipheriv(
      "aes-128-gcm",
      hkdf(key, salt, about("Content-Encoding: aes128gcm"), 16),
      hkdf(key, salt, about("Content-Encoding: nonce"), 12),
    );
    open.setAuthTag(text.subarray(-16));
    const plain = Buffer.concat([open.update(text.subarray(0, -16)), open.final()]);
    // the text ends with a mark and as many empty bytes as hide its length
    return JSON.parse(plain.subarray(0, plain.lastIndexOf(2)).toString("utf8")) as Pushed;
  };

  return {
    received: async () => {
      const r = await request.get("/api/v1/test/push", { params: { device } });
      expect(r.ok()).toBe(true);
      return ((await r.json()) as Array<{ body: string }>).map((p) => read(p.body));
    },
    deliver: async (page, message) => {
      const cdp = await context.newCDPSession(page);
      const found = new Promise<string>((done) => {
        cdp.on("ServiceWorker.workerRegistrationUpdated", ({ registrations }) => {
          const ours = registrations.find((r) => r.scopeURL === `${origin}/` && !r.isDeleted);
          if (ours) done(ours.registrationId);
        });
      });
      await cdp.send("ServiceWorker.enable");
      await cdp.send("ServiceWorker.deliverPushMessage", {
        origin,
        registrationId: await found,
        data: JSON.stringify(message),
      });
      await cdp.detach();
    },
    shown: (page) =>
      page.evaluate(async () => {
        const worker = await navigator.serviceWorker.getRegistration("/");
        return ((await worker?.getNotifications()) ?? []).map((n) => `${n.title}: ${n.body}`);
      }),
    tap: async (page) => {
      const worker =
        context.serviceWorkers().find((w) => w.url().endsWith("/push-sw.js")) ??
        (await context.waitForEvent("serviceworker"));
      // the page brings the worker back to life, should the browser have put it to sleep
      await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
      await worker.evaluate(async () => {
        const scope = globalThis as unknown as {
          registration: ServiceWorkerRegistration;
          NotificationEvent: new (type: string, init: { notification: Notification }) => Event;
          dispatchEvent(e: Event): boolean;
        };
        const [notification] = await scope.registration.getNotifications();
        if (!notification) throw new Error("nothing stands on the screen");
        scope.dispatchEvent(new scope.NotificationEvent("notificationclick", { notification }));
      });
    },
  };
}
