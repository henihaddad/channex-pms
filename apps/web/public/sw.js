// What runs on a phone when no page is open (spec 09 §9.13): it shows what we send there and opens
// the right page when somebody taps it.
//
// For whoever cleans (OPS-6, spec 08 §8.7) it also keeps their page, as it was last seen, for a
// place without a signal. The network always comes first. Only that page and what it is built from
// are kept: no page of the console, no photo and no calendar ever stays on a phone because somebody
// once looked at a clean.
const CACHE = "pms-cleaner-v3";
const PARTS = ["script", "style", "font"];
const theirPage = (url) => url.pathname === "/cleaner" || /^\/clean\/[^/]+$/.test(url.pathname);
const keep = (request, response) =>
  caches
    .open(CACHE)
    .then((c) => c.put(request, response))
    .catch(() => undefined);
/** The page itself, for the next time it is opened without a signal. */
const keepPage = (href) =>
  fetch(href, { credentials: "same-origin" })
    .then((r) => (r.ok && !r.redirected ? keep(href, r) : undefined))
    .catch(() => undefined);

self.addEventListener("install", (e) => {
  self.skipWaiting();
  // the page that brought us here was loaded before we could see it
  e.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((all) =>
      Promise.all(
        all
          .map((c) => new URL(c.url))
          .filter(theirPage)
          .map((u) => keepPage(u.origin + u.pathname)),
      ),
    ),
  );
});
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((all) =>
        Promise.all(
          all
            .filter((k) => k.startsWith("pms-cleaner-") && k !== CACHE)
            .map((k) => caches.delete(k)),
        ),
      )
      // the page is asked for while this script still starts: nobody waits for it
      .then(() => self.registration.navigationPreload?.enable())
      .then(() => self.clients.claim()),
  );
});

// ---- pages ---------------------------------------------------------------------------------------

/** The way back for an app that has no browser around it: without a signal it would show nothing. */
const NO_SIGNAL = {
  en: [
    "No connection",
    "OTAbridge shows what stands now, and needs the internet for that.",
    "Try again",
  ],
  fr: [
    "Pas de connexion",
    "OTAbridge montre l’état du moment, et a besoin d’internet pour cela.",
    "Réessayer",
  ],
  ar: [
    "لا يوجد اتصال",
    "يعرض OTAbridge الوضع كما هو الآن، ويحتاج إلى الإنترنت من أجل ذلك.",
    "إعادة المحاولة",
  ],
};
const noSignal = () => {
  const lang = (self.navigator.language || "en").slice(0, 2);
  const [title, line, again] = NO_SIGNAL[lang] ?? NO_SIGNAL.en;
  return new Response(
    `<!doctype html><html lang="${lang in NO_SIGNAL ? lang : "en"}" dir="${lang === "ar" ? "rtl" : "ltr"}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>body{margin:0;min-height:100vh;display:grid;place-content:center;gap:12px;padding:24px;font:16px/1.5 system-ui,sans-serif;background:#f4f5f4;color:#101413;text-align:center}h1{margin:0;font-size:24px}p{margin:0;color:#5b6764;max-width:32ch}a{justify-self:center;margin-top:8px;padding:12px 24px;border-radius:999px;background:#0f766e;color:#fff;font-weight:600;text-decoration:none}</style><h1>${title}</h1><p>${line}</p><a href="">${again}</a></html>`,
    { status: 503, headers: { "content-type": "text/html; charset=utf-8" } },
  );
};

const answerFromHere = async (e, url, answer) => {
  const kept =
    (await caches.match(e.request)) ??
    (theirPage(url) ? await caches.match(url.origin + url.pathname) : undefined);
  if (kept) return kept;
  if (e.request.mode === "navigate") return noSignal();
  return answer;
};

/** Asked for by a page that is not a cleaner's: what the console is built from is none of our business. */
const forTheConsole = (request) => {
  if (!request.referrer) return false;
  const from = new URL(request.referrer);
  return !theirPage(from) && !/\.(css|m?js)$/.test(from.pathname);
};

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== self.location.origin) return;
  const page = e.request.mode === "navigate";
  const part = PARTS.includes(e.request.destination) && !forTheConsole(e.request);
  if (!page && !part && !theirPage(url)) return;
  const answer = Promise.resolve(page ? e.preloadResponse : undefined).then(
    (early) => early ?? fetch(e.request),
  );
  e.respondWith(
    answer
      .then(async (res) => {
        if (!res.ok || res.redirected) return res;
        // a font is asked for by a stylesheet: whose page it is for, only its window knows
        const by = page ? undefined : await self.clients.get(e.clientId);
        if (theirPage(url) || (by && theirPage(new URL(by.url)))) keep(e.request, res.clone());
        return res;
      })
      .catch(() => answerFromHere(e, url, Response.error())),
  );
  // the page brought itself up to date: so does the copy
  if (theirPage(url) && url.search)
    e.waitUntil(
      answer
        .then((r) => (r.ok ? keepPage(url.origin + url.pathname) : undefined))
        .catch(() => undefined),
    );
});

// ---- notifications ---------------------------------------------------------------------------------

self.addEventListener("push", (e) => {
  let n = {};
  try {
    n = e.data.json().notification ?? {};
  } catch {
    // nothing readable: something has to be shown all the same, or the phone takes the right back
  }
  let path = "/";
  try {
    const to = new URL(n.navigate ?? "/", self.location.origin);
    path = to.pathname + to.search;
  } catch {
    // the first page then
  }
  const count = n.app_badge === undefined ? NaN : Number(n.app_badge);
  const shown = self.registration.showNotification(n.title || "OTAbridge", {
    body: n.body || "",
    lang: n.lang || "",
    dir: n.dir || "auto",
    icon: "/icon-192.png",
    badge: "/icon-badge.png",
    ...(n.tag ? { tag: n.tag, renotify: true } : {}),
    data: { path },
  });
  const badge =
    Number.isFinite(count) && "setAppBadge" in self.navigator
      ? (count > 0 ? self.navigator.setAppBadge(count) : self.navigator.clearAppBadge()).catch(
          () => undefined,
        )
      : undefined;
  e.waitUntil(Promise.all([shown, badge]));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  // our own site, whatever was sent
  const href = self.location.origin + (e.notification.data?.path ?? "/");
  e.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((all) => {
      const there = all.find((c) => c.url === href);
      return there ? there.focus() : self.clients.openWindow(href);
    }),
  );
});
