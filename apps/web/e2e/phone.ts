import {
  createDecipheriv,
  createECDH,
  hkdfSync,
  randomBytes,
  randomUUID,
  type ECDH,
} from "node:crypto";
import type { APIRequestContext, BrowserContext, Page, Worker } from "@playwright/test";

/**
 * A phone in a test. No browser of a test run can sign up with a push service, so the address it
 * would get is made here; everything after that is real: what we send is opened with the browser's
 * own key and handed to the service worker, as the push service would.
 */
export interface Phone {
  endpoint: string;
  /** What was sent there, in clear, the newest last. */
  rings: (request: APIRequestContext) => Promise<Ring[]>;
}

export interface Ring {
  title: string;
  body: string;
  navigate: string;
  tag: string;
  lang: string;
}

const info = (text: string, ...more: Buffer[]) =>
  Buffer.concat([Buffer.from(`${text}\0`), ...more]);
const hkdf = (secret: Buffer, salt: Buffer, about: Buffer, length: number) =>
  Buffer.from(hkdfSync("sha256", secret, salt, about, length));

/** RFC 8291 from the browser's side: written apart from what the server does, on purpose. */
function open(sealed: Buffer, own: ECDH, auth: Buffer): string {
  const salt = sealed.subarray(0, 16);
  const theirs = sealed.subarray(21, 21 + sealed[20]!);
  const text = sealed.subarray(21 + sealed[20]!);
  const both = info("WebPush: info", own.getPublicKey(), theirs);
  const secret = hkdf(own.computeSecret(theirs), auth, both, 32);
  const key = hkdf(secret, salt, info("Content-Encoding: aes128gcm"), 16);
  const nonce = hkdf(secret, salt, info("Content-Encoding: nonce"), 12);
  const cipher = createDecipheriv("aes-128-gcm", key, nonce);
  cipher.setAuthTag(text.subarray(-16));
  const clear = Buffer.concat([cipher.update(text.subarray(0, -16)), cipher.final()]);
  return clear.subarray(0, clear.lastIndexOf(2)).toString("utf8");
}

/** Allows notifications in this browser and gives it an address; call it before a page opens. */
export async function phone(context: BrowserContext): Promise<Phone> {
  const own = createECDH("prime256v1");
  own.generateKeys();
  const auth = randomBytes(16);
  const endpoint = `https://fcm.googleapis.com/fcm/send/${randomUUID()}`;
  await context.grantPermissions(["notifications"]);
  await context.addInitScript(
    (o) => {
      const KEY = "test.push";
      const now = () => {
        const kept = localStorage.getItem(KEY);
        if (!kept) return null;
        return {
          endpoint: o.endpoint,
          options: { applicationServerKey: Uint8Array.from(JSON.parse(kept) as number[]).buffer },
          toJSON: () => ({ endpoint: o.endpoint, keys: { p256dh: o.p256dh, auth: o.auth } }),
          unsubscribe: () => {
            localStorage.removeItem(KEY);
            return Promise.resolve(true);
          },
        } as unknown as PushSubscription;
      };
      PushManager.prototype.getSubscription = () => Promise.resolve(now());
      PushManager.prototype.subscribe = (options) => {
        const key = new Uint8Array(options?.applicationServerKey as ArrayBuffer);
        localStorage.setItem(KEY, JSON.stringify([...key]));
        return Promise.resolve(now()!);
      };
    },
    { endpoint, p256dh: own.getPublicKey("base64url"), auth: auth.toString("base64url") },
  );
  return {
    endpoint,
    rings: async (request) => {
      const r = await request.get("/api/v1/test/push", { params: { to: endpoint } });
      const { pushes } = (await r.json()) as { pushes: { body: string }[] };
      return pushes.map(
        (p) =>
          (
            JSON.parse(open(Buffer.from(p.body, "base64"), own, auth)) as {
              notification: Ring;
            }
          ).notification,
      );
    },
  };
}

/** What a service worker has and a page has not; TypeScript knows one of the two at a time. */
type Waiting<T> = new (
  type: string,
  about: T,
) => Event & {
  waitUntil: (work: Promise<unknown>) => void;
};
interface InWorker {
  registration: ServiceWorkerRegistration;
  clients: { openWindow: (url: string) => Promise<null> };
  WindowClient: { prototype: { focus: () => Promise<unknown>; url: string } };
  dispatchEvent: (e: Event) => boolean;
  PushEvent: Waiting<{ data: string }>;
  NotificationEvent: Waiting<{ notification: Notification }>;
}

/** Hands a message to the service worker of this page, which shows it; answers what stands there. */
export async function deliver(page: Page, ring: Ring): Promise<{ title: string; body: string }[]> {
  await page.evaluate(() => navigator.serviceWorker.ready);
  const [worker] = page.context().serviceWorkers() as [Worker];
  return worker.evaluate(async (notification) => {
    const sw = self as unknown as InWorker;
    const waits: Promise<unknown>[] = [];
    const e = new sw.PushEvent("push", { data: JSON.stringify({ notification }) });
    e.waitUntil = (work) => void waits.push(work);
    sw.dispatchEvent(e);
    await Promise.all(waits);
    return (await sw.registration.getNotifications()).map((n) => ({
      title: n.title,
      body: n.body,
    }));
  }, ring);
}

/** A tap on the newest one: the address that opens, or comes to the front when it is open. */
export async function tap(page: Page): Promise<string> {
  const [worker] = page.context().serviceWorkers() as [Worker];
  return worker.evaluate(async () => {
    const sw = self as unknown as InWorker;
    const [notification] = (await sw.registration.getNotifications()).reverse();
    let opened = "";
    // only a real finger may do that
    sw.WindowClient.prototype.focus = function () {
      opened = this.url;
      return Promise.resolve(this);
    };
    sw.clients.openWindow = (url) => {
      opened = url;
      return Promise.resolve(null);
    };
    const waits: Promise<unknown>[] = [];
    const e = new sw.NotificationEvent("notificationclick", { notification: notification! });
    e.waitUntil = (work) => void waits.push(work);
    sw.dispatchEvent(e);
    await Promise.all(waits);
    return opened;
  });
}
