/**
 * My day without a signal (spec 08 OPS-6): the page and its scripts, nothing else. The cleans and
 * the repairs themselves are kept by the page, under the name of whoever they belong to.
 */
const CACHE = "pms-cleaner-v2";
/** `/cleaner`, or the page behind a link of somebody's own: each has a worker for itself. */
const PAGE = new URL(self.registration.scope).pathname;
/** The first version answered for the whole site; it only has to go. */
const EVERYWHERE = PAGE === "/";
const kept = (url) =>
  !EVERYWHERE &&
  url.origin === self.location.origin &&
  (url.pathname === PAGE || url.pathname.startsWith("/_next/static/"));

self.addEventListener("install", (e) => {
  if (!EVERYWHERE) e.waitUntil(caches.open(CACHE).then((c) => c.addAll([PAGE])));
  self.skipWaiting();
});
self.addEventListener("activate", (e) => {
  e.waitUntil(
    (async () => {
      // the first version kept a copy of every page of the console somebody had opened
      await caches.delete("pms-cleaner-v1");
      if (EVERYWHERE) {
        await self.registration.unregister();
        return;
      }
      await self.clients.claim();
    })(),
  );
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || !kept(url)) return;
  // one copy of the page, whichever day its address names
  const key = url.pathname === PAGE ? PAGE : e.request;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        // a sign-in page is not the page, and neither is what an old link says
        if (res.ok && !res.redirected) {
          const copy = res.clone();
          caches
            .open(CACHE)
            .then((c) => c.put(key, copy))
            .catch(() => undefined);
        }
        return res;
      })
      .catch(async () => (await caches.match(key)) ?? Response.error()),
  );
});
