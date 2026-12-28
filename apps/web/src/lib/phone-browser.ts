/**
 * What this browser can do about notifications and what it is set to (spec 09 §9.13). Only for the
 * browser: call it from events and effects.
 */
export type PhoneState =
  | "looking"
  /** It cannot show any. */
  | "none"
  /** An iPhone or iPad shows them for an app on the Home Screen only. */
  | "install"
  /** Refused for this site; only the browser's own settings take that back. */
  | "blocked"
  | "off"
  | "on";

/** What a browser hands over so that it can be rung (W3C Push API). */
export interface BrowserSubscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/**
 * Whose phone this browser is. The browser has one address for all of them: somebody can work for
 * two hosts, and clean for a third.
 */
const MARK = "pms.phone";
const marks = (): string[] => {
  try {
    const kept = JSON.parse(localStorage.getItem(MARK) ?? "[]") as unknown;
    return Array.isArray(kept) ? kept.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
};
export const isMarked = (who: string): boolean => marks().includes(who);
export function setMark(who: string, on: boolean): void {
  const others = marks().filter((x) => x !== who);
  try {
    localStorage.setItem(MARK, JSON.stringify(on ? [...others, who] : others));
  } catch {
    // no storage: it rings all the same, only this page does not know it next time
  }
}

/** Opened from its own icon, without a browser around it. */
export const isApp = (): boolean =>
  window.matchMedia("(display-mode: standalone)").matches ||
  ("standalone" in navigator && navigator.standalone === true);

/** An iPad says it is a Mac, with fingers. */
const isApple = (): boolean =>
  /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

export const canRing = (): boolean =>
  "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

async function subscription(): Promise<PushSubscription | null> {
  const worker = await navigator.serviceWorker.getRegistration("/");
  return (await worker?.pushManager.getSubscription()) ?? null;
}

export async function phoneState(who: string): Promise<PhoneState> {
  if (!canRing()) return isApple() && !isApp() ? "install" : "none";
  if (Notification.permission === "denied") return "blocked";
  if (Notification.permission !== "granted" || !isMarked(who)) return "off";
  return (await subscription()) ? "on" : "off";
}

const bytes = (base64url: string) =>
  Uint8Array.from(atob(base64url.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

/** Something that hangs is something that failed: a button must not wait for ever. */
const inTime = <T>(work: Promise<T>): Promise<T> =>
  Promise.race([
    work,
    new Promise<never>((_, fail) => setTimeout(() => fail(new Error("too slow")), 15_000)),
  ]);

/** The address of this browser at its push service, asked for anew when it was made for another key. */
export async function subscribe(publicKey: string): Promise<BrowserSubscription> {
  await inTime(navigator.serviceWorker.register("/sw.js"));
  const { pushManager } = await inTime(navigator.serviceWorker.ready);
  const ours = bytes(publicKey);
  let now = await pushManager.getSubscription();
  const before = now?.options.applicationServerKey;
  if (now && before && new Uint8Array(before).join() !== ours.join()) {
    await now.unsubscribe();
    now = null;
  }
  now ??= await inTime(
    pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: ours }),
  );
  const { endpoint, keys } = now.toJSON();
  return {
    endpoint: endpoint ?? "",
    keys: { p256dh: keys?.p256dh ?? "", auth: keys?.auth ?? "" },
  };
}

/** Rings for them no more; the browser gives up its address when it rings for nobody else either. */
export async function unsubscribe(
  who: string,
  stop: (endpoint: string) => Promise<unknown>,
): Promise<void> {
  const now = await subscription();
  if (now) await stop(now.endpoint);
  setMark(who, false);
  if (now && marks().length === 0) await now.unsubscribe();
}

// ---- the app itself -----------------------------------------------------------------------------

/** What Chrome, Edge and Samsung Internet hand over when the app can be installed from a button. */
export interface InstallOffer extends Event {
  prompt(): Promise<{ outcome: "accepted" | "dismissed" }>;
}
let offer: InstallOffer | null = null;
const listeners = new Set<() => void>();
export const installOffer = (): InstallOffer | null => offer;
export function setInstallOffer(now: InstallOffer | null): void {
  offer = now;
  for (const tell of listeners) tell();
}
export function onInstallOffer(tell: () => void): () => void {
  listeners.add(tell);
  return () => listeners.delete(tell);
}
