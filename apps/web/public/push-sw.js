/**
 * Notifications while the app is closed (spec 09 §9.11), and nothing else: this worker keeps no
 * page and answers no request. A message says all there is to show; where a tap leads is always a
 * page of this address, whatever the message says.
 */

/** How long an open page may take to answer before the worker decides alone. */
const SHOWN_WITHIN_MS = 1500;
/** Shorter: a browser lets a page be opened for about a second after the tap. */
const FREE_WITHIN_MS = 400;

/** Safari takes the permission away from a site that gets a message and shows nothing. */
const ALWAYS_SHOWS =
  /Safari\//.test(navigator.userAgent) && !/Chrom(?:e|ium)\//.test(navigator.userAgent);

const windows = () => self.clients.matchAll({ type: "window", includeUncontrolled: true });

/** A question to an open page. A page that does not know it, or is gone, has said no. */
const asked = (page, question, withinMs) =>
  new Promise((done) => {
    const { port1, port2 } = new MessageChannel();
    const late = setTimeout(() => done(false), withinMs);
    port1.onmessage = (e) => {
      clearTimeout(late);
      done(e.data === true);
    };
    page.postMessage(question, [port2]);
  });

const pathOf = (address) => {
  try {
    const u = new URL(address, self.location.origin);
    return u.pathname + u.search;
  } catch {
    return "/";
  }
};

async function show(message) {
  const n = message.notification ?? {};
  const open = await windows();
  const path = pathOf(n.navigate ?? "/");
  if (!ALWAYS_SHOWS && n.tag !== "test") {
    // somebody at work in the app sees it on the page in front of them
    const front = open.find((w) => w.focused);
    if (front && (await asked(front, { type: "shown", path }, SHOWN_WITHIN_MS))) return;
  }
  for (const w of open) w.postMessage({ type: "look" });
  await self.registration.showNotification(n.title ?? "OTAbridge", {
    body: n.body ?? "",
    lang: n.lang ?? "",
    dir: n.dir ?? "auto",
    icon: pathOf(n.icon ?? "/icon-192.png"),
    badge: pathOf(n.badge ?? "/icon-badge.png"),
    ...(n.tag ? { tag: n.tag, renotify: true } : {}),
    ...(n.timestamp ? { timestamp: n.timestamp } : {}),
    requireInteraction: n.requireInteraction === true,
    data: { path },
  });
  if (Number.isInteger(message.app_badge) && self.navigator.setAppBadge)
    await self.navigator.setAppBadge(message.app_badge).catch(() => undefined);
}

/** To the page it is about: in a window that is open and free, else in a new one. */
async function go(path) {
  const open = await windows();
  const free = await Promise.all(open.map((w) => asked(w, { type: "free" }, FREE_WITHIN_MS)));
  const page = open.find((_, i) => free[i]);
  if (!page) return self.clients.openWindow(path);
  page.postMessage({ type: "go", path });
  return page.focus();
}

/** The browser gave itself a new address: whoever has notifications on here keeps them. */
async function moved(e) {
  const options = e.oldSubscription?.options;
  const subscription =
    e.newSubscription ??
    (options &&
      (await self.registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: options.applicationServerKey,
      })));
  if (!subscription) return;
  // nothing for a browser somebody signed in on, a header for one that came by a link (`this-device.ts`)
  const laid = await caches.match("/way-in", { cacheName: "pms-push" });
  const wayIn = laid ? await laid.json() : {};
  const post = (path, body) =>
    fetch(path, {
      method: "POST",
      headers: { ...wayIn, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const tell = () =>
    post("/api/v1/notices/devices", {
      subscription: subscription.toJSON(),
      renew: true,
      was: e.oldSubscription?.endpoint,
    });
  if ((await tell()).status === 401 && (await post("/api/v1/auth/refresh", {})).ok) await tell();
}

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("push", (e) => {
  let message = {};
  try {
    message = e.data?.json() ?? {};
  } catch {
    // not one of ours; something has to be shown for it all the same
  }
  e.waitUntil(show(message));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(go(e.notification.data?.path ?? "/n"));
});
self.addEventListener("pushsubscriptionchange", (e) => e.waitUntil(moved(e)));
