/**
 * My day without a signal (spec 08 OPS-6): the page and its scripts, nothing else. The cleans and
 * the repairs themselves are kept by the page, under the name of whoever is signed in.
 */
const CACHE = "pms-cleaner-v2";
const kept = (url) =>
  url.origin === self.location.origin &&
  (url.pathname === "/cleaner" || url.pathname.startsWith("/_next/static/"));

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(["/cleaner"])));
  self.skipWaiting();
});
self.addEventListener("activate", (e) => {
  e.waitUntil(
    (async () => {
      // the first version kept a copy of every page of the console somebody had opened
      await caches.delete("pms-cleaner-v1");
      if (new URL(self.registration.scope).pathname === "/") {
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
  const key = url.pathname === "/cleaner" ? "/cleaner" : e.request;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        // a sign-in page is not the page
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
