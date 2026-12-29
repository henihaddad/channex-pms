import { ask, Unanswered } from "@/lib/ask";
import { byLink } from "@/lib/link";

/**
 * This browser as a device that shows notifications (spec 09 §9.11): what it can, and switching it
 * on, off and on again. Everything here runs in the browser only.
 */
export type DeviceState =
  /** Not known yet: the server cannot tell. */
  | "checking"
  /** The page came over plain http: no browser shows notifications for it. */
  | "insecure"
  /** An iPhone or iPad shows them only for an app on its Home Screen. */
  | "install"
  | "unsupported"
  /** Refused once: only the browser's own settings can change that. */
  | "blocked"
  | "off"
  | "on";

const PATH = "/api/v1/notices/devices";
const WORKER = "/push-sw.js";
const KEPT = "pms.push";
/** Phones lose their address now and then; often enough to be back within the day. */
const RENEW_AFTER_MS = 12 * 3600_000;

/** Who switched it on here. Somebody else who signs in on this browser is asked themselves. */
interface Kept {
  user: string;
  /** Their sign-in, as the server sees it: with the next one the device is a new one to it. */
  session: string;
  endpoint: string;
  /** What the server calls this device. */
  id: string;
  at: number;
}
const kept = (): Kept | null => {
  try {
    return JSON.parse(localStorage.getItem(KEPT) ?? "null") as Kept | null;
  } catch {
    return null;
  }
};
const keep = (k: Kept | null): void => {
  try {
    if (k) localStorage.setItem(KEPT, JSON.stringify(k));
    else localStorage.removeItem(KEPT);
  } catch {
    // private browsing: it works until the page is closed
  }
};

export const browserZone = (): string => new Intl.DateTimeFormat().resolvedOptions().timeZone;

const isApplePhone = (): boolean =>
  /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  // an iPad says it is a Mac; no Mac has a touch screen
  (navigator.userAgent.includes("Macintosh") && navigator.maxTouchPoints > 1);
const onHomeScreen = (): boolean =>
  window.matchMedia("(display-mode: standalone)").matches ||
  (navigator as { standalone?: boolean }).standalone === true;

/** Null when it can be switched on. */
function hindrance(): DeviceState | null {
  if (!window.isSecureContext) return "insecure";
  if (isApplePhone() && !onHomeScreen()) return "install";
  if (!("serviceWorker" in navigator && "PushManager" in window && "Notification" in window))
    return "unsupported";
  return Notification.permission === "denied" ? "blocked" : null;
}

const bytes = (base64url: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(base64url.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const sameKey = (sub: PushSubscription, key: string): boolean => {
  const had = sub.options.applicationServerKey;
  if (!had) return false;
  const now = bytes(key);
  const was = new Uint8Array(had);
  return was.length === now.length && was.every((b, i) => b === now[i]);
};

const registration = () => navigator.serviceWorker.getRegistration("/");

async function subscribe(): Promise<PushSubscription> {
  const { key } = await ask<{ key: string }>(PATH);
  const reg = await navigator.serviceWorker.register(WORKER, { scope: "/" });
  // the page for cleaners has a worker of its own: `serviceWorker.ready` would wait for that one
  const starting = reg.installing ?? reg.waiting;
  if (!reg.active && starting)
    await new Promise<void>((done) => {
      const look = () => {
        if (starting.state === "activated" || starting.state === "redundant") done();
      };
      starting.addEventListener("statechange", look);
      look();
    });
  const had = await reg.pushManager.getSubscription();
  if (had && sameKey(had, key)) return had;
  await had?.unsubscribe();
  return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(key) });
}

/** `was`: the address it had before, which nobody listens at any more. */
const tell = (sub: PushSubscription, o: { renew?: boolean; was?: string } = {}) =>
  ask<{ id: string }>(PATH, {
    body: { subscription: sub.toJSON(), zone: browserZone(), ...o },
  });

/**
 * A browser changes an address while no page is open, and the worker that hears of it knows of no
 * link: how this browser came in is laid down for it (`push-sw.js`).
 */
async function wayIn(): Promise<void> {
  const laid = await caches.open("pms-push");
  await laid.put("/way-in", Response.json(byLink()));
}

export interface Me {
  user: string;
  session: string;
}

/** Straight from a click: a browser asks its question only then. Null: they closed the question. */
export async function turnOn(me: Me): Promise<{ state: DeviceState; id: string | null }> {
  const allowed = await Notification.requestPermission();
  if (allowed !== "granted") return { state: hindrance() ?? "off", id: null };
  const sub = await subscribe();
  const { id } = await tell(sub);
  keep({ ...me, endpoint: sub.endpoint, id, at: Date.now() });
  await wayIn().catch(() => undefined);
  return { state: "on", id };
}

/** This browser shows nothing any more, whatever the server still knows. */
async function forget(): Promise<void> {
  keep(null);
  await (await (await registration())?.pushManager.getSubscription())?.unsubscribe();
}

export async function turnOff(): Promise<void> {
  const was = kept();
  await forget();
  if (was) await ask(`${PATH}/${was.id}`, { method: "DELETE" });
}

/** What the server calls this device, while it is on. */
export const deviceId = (): string | null => kept()?.id ?? null;

/**
 * Whether it is on, asked with every page that is opened. What this person switched on here stays
 * on: after signing in again, and after the phone has thrown its address away. What they switched
 * off from another device goes off here. `now`: also when there was no need to ask the server yet.
 */
export async function stillOn(me: Me, now = false): Promise<DeviceState> {
  const no = hindrance();
  if (no) return no;
  const was = kept();
  if (Notification.permission !== "granted" || was?.user !== me.user) return "off";
  let sub = (await (await registration())?.pushManager.getSubscription()) ?? null;
  const known = sub !== null && was.session === me.session && was.endpoint === sub.endpoint;
  if (known && !now && Date.now() - was.at < RENEW_AFTER_MS) return "on";
  try {
    sub ??= await subscribe();
    const { id } = await tell(sub, known ? { renew: true } : { was: was.endpoint });
    keep({ ...me, endpoint: sub.endpoint, id, at: Date.now() });
    await wayIn().catch(() => undefined);
    return "on";
  } catch (e) {
    // off from another device: here too. Anything else is a matter of the moment
    if (!(e instanceof Unanswered && e.status === 404)) return known ? "on" : "off";
    await forget();
    return "off";
  }
}
