// For whoever cleans (OPS-6, spec 08 §8.7): their page opens without a signal, as it was last seen.
// The network always comes first. Only that page and what it is built from are kept: no page of the
// console, no photo and no calendar ever stays on a phone because somebody once looked at a clean.
const CACHE = "pms-cleaner-v2";
const PARTS = ["script", "style", "font"];
const theirPage = (url) => url.pathname === "/cleaner" || /^\/clean\/[^/]+$/.test(url.pathname);
const kept = (request, url) =>
  request.method === "GET" &&
  url.origin === self.location.origin &&
  (theirPage(url) || PARTS.includes(request.destination));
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
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((all) =>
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
          all.filter((k) => k.startsWith("pms-cleaner-") && k !== CACHE).map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (!kept(e.request, url)) return;
  const answer = fetch(e.request);
  e.respondWith(
    answer
      .then((res) => {
        if (res.ok && !res.redirected) keep(e.request, res.clone());
        return res;
      })
      .catch(() =>
        caches
          .match(e.request)
          .then((m) => m ?? (theirPage(url) ? caches.match(url.origin + url.pathname) : undefined))
          .then((m) => m ?? Response.error()),
      ),
  );
  // the page brought itself up to date: so does the copy
  if (theirPage(url) && url.search)
    e.waitUntil(answer.then((r) => (r.ok ? keepPage(url.origin + url.pathname) : undefined)).catch(() => undefined));
});
