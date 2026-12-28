/**
 * Notices on a phone or a computer whose app is closed (spec 09 §9.11): Web Push as browsers
 * offer it. A browser hands over an address at its maker's push service and two keys; whatever is
 * sent there is encrypted for that browser alone and signed with this installation's own key.
 */
import { withoutEnding } from "../shared/trim.js";

/** Where to send to, as the browser gave it. */
export interface PushTarget {
  endpoint: string;
  /** The browser's public key: 65 bytes, base64url. */
  p256dh: string;
  /** Its shared secret: 16 bytes, base64url. */
  auth: string;
}

/** The installation's key pair (P-256), both halves raw and base64url. */
export interface PushKey {
  publicKey: string;
  privateKey: string;
}

export interface PushMessage {
  /** What the page or the service worker reads; encrypted on the way. */
  payload: string;
  urgent: boolean;
  /** How long the push service keeps it for a phone that is off. */
  ttlSeconds: number;
  /** A later message with the same topic replaces one that was not delivered yet. */
  topic?: string;
}

/** What a phone shows: all of it, so it never has to ask for more. */
export interface NoticePush {
  title: string;
  body: string;
  /** Where a tap leads, on this installation's own address. */
  path: string;
  /** A later notice with the same tag takes this one's place. */
  tag: string;
  urgent: boolean;
  /** How many are new in all: the figure on the app's icon. */
  count: number;
  lang: string;
  at: string;
}

/**
 * The message as the Push API writes it down (a declarative push message, W3C push-api §3.3). An
 * iPhone shows such a one by itself, also after it has thrown our service worker away to save
 * space; every other browser hands it to the service worker, which reads the same fields.
 */
export interface PushPayload {
  web_push: 8030;
  app_badge: number;
  notification: {
    title: string;
    body: string;
    lang: string;
    dir: "ltr" | "rtl";
    /** Where a tap leads, with the installation's address in front. */
    navigate: string;
    tag: string;
    timestamp: number;
    icon: string;
    badge: string;
    /** Something new about the same thing rings again. */
    renotify: true;
    /** It stays on a computer's screen until somebody has dealt with it. */
    requireInteraction: boolean;
    /** The figure on the icon, where Safari looked for it before May 2025. */
    app_badge: string;
  };
}

const RTL: ReadonlySet<string> = new Set(["ar"]);

export function pushPayload(p: NoticePush, appUrl: string): PushPayload {
  const here = (path: string): string => new URL(path, appUrl).href;
  return {
    web_push: 8030,
    app_badge: p.count,
    notification: {
      title: p.title,
      body: p.body,
      lang: p.lang,
      dir: RTL.has(p.lang) ? "rtl" : "ltr",
      navigate: here(p.path),
      tag: p.tag,
      timestamp: Date.parse(p.at),
      icon: here("/icon-192.png"),
      badge: here("/icon-badge.png"),
      renotify: true,
      requireInteraction: p.urgent,
      app_badge: String(p.count),
    },
  };
}

/**
 * sent: the push service took it. gone: that browser does not want any more, forget its address.
 * later: try again. refused: it will never take this message.
 */
export type PushOutcome = "sent" | "gone" | "later" | "refused";

/** Implemented in packages/runtime with nothing but WebCrypto and fetch. */
export interface PushSender {
  newKey(): Promise<PushKey>;
  send(to: PushTarget, message: PushMessage, key: PushKey): Promise<PushOutcome>;
}

/** The push services browsers use: nothing is ever posted to an address somebody made up. */
const SERVICES: readonly RegExp[] = [
  /^fcm\.googleapis\.com$/,
  /^(?:[a-z0-9-]+\.)*push\.services\.mozilla\.com$/,
  /^(?:[a-z0-9-]+\.)*push\.apple\.com$/,
  /^(?:[a-z0-9-]+\.)*notify\.windows\.com$/,
];

const bytesIn = (base64url: string): number =>
  /^[A-Za-z0-9_-]+$/.test(base64url) ? Math.floor((base64url.length * 3) / 4) : -1;

/**
 * A subscription as a browser's `toJSON()` writes it, or null when it is not one we can send to.
 * `own` is this installation's own address, let through for tests only.
 */
export function pushTarget(raw: unknown, own?: string): PushTarget | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { endpoint, keys } = raw as { endpoint?: unknown; keys?: unknown };
  if (typeof endpoint !== "string" || endpoint.length > 2_000) return null;
  if (typeof keys !== "object" || keys === null) return null;
  const { p256dh, auth } = keys as { p256dh?: unknown; auth?: unknown };
  if (typeof p256dh !== "string" || typeof auth !== "string") return null;
  const k = withoutEnding(p256dh, "=");
  const a = withoutEnding(auth, "=");
  if (bytesIn(k) !== 65 || bytesIn(a) !== 16) return null;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return null;
  }
  const known =
    url.protocol === "https:" &&
    url.port === "" &&
    url.username === "" &&
    url.password === "" &&
    SERVICES.some((s) => s.test(url.hostname));
  if (!known && !(own && url.origin === own)) return null;
  return { endpoint: url.href, p256dh: k, auth: a };
}

/**
 * What the settings call a device: the browser and the system it says it runs on. Enough to tell
 * the office computer from the phone, and nothing that would follow somebody around.
 */
export function deviceName(userAgent: string): string {
  const ua = userAgent;
  const system = /iPhone/.test(ua)
    ? "iPhone"
    : /iPad/.test(ua)
      ? "iPad"
      : /Android/.test(ua)
        ? "Android"
        : /CrOS/.test(ua)
          ? "ChromeOS"
          : /Windows/.test(ua)
            ? "Windows"
            : /Macintosh|Mac OS X/.test(ua)
              ? "Mac"
              : /Linux/.test(ua)
                ? "Linux"
                : null;
  const browser = /EdgA?\/|EdgiOS\//.test(ua)
    ? "Edge"
    : /SamsungBrowser\//.test(ua)
      ? "Samsung Internet"
      : /OPR\/|Opera\//.test(ua)
        ? "Opera"
        : /Firefox\/|FxiOS\//.test(ua)
          ? "Firefox"
          : /Chrome\/|CriOS\//.test(ua)
            ? "Chrome"
            : /Safari\//.test(ua) || system === "iPhone" || system === "iPad"
              ? "Safari"
              : null;
  return [browser, system].filter((x) => x !== null).join(" · ") || "Browser";
}
