/**
 * The photos somebody took on this phone (spec 08 OPS-6, OPS-8): until they can be sent, and after
 * that to show them without a signal. The browser's cache has room for them; local storage, where
 * the day and the queue live, has not.
 */
const SHELF = "pms-photos";
const KEPT_AT = "x-kept-at";
const A_DAY = 86_400_000;
const at = (id: string) => `/photo-on-this-phone/${id}`;
const idAt = (url: string) => url.slice(url.lastIndexOf("/") + 1);

/** Where the browser has no such cache, or lets nobody use it, they last as long as the page. */
const pocket = new Map<string, Blob>();
/** What the page shows them under. */
const shown = new Map<string, string>();
const shelf = (): Promise<Cache | null> =>
  typeof caches === "undefined" ? Promise.resolve(null) : caches.open(SHELF).catch(() => null);

export async function shelve(id: string, photo: Blob): Promise<void> {
  try {
    const s = await shelf();
    if (!s) throw new Error("no shelf");
    const kept = { headers: { [KEPT_AT]: String(Date.now()) } };
    await s.put(at(id), new Response(photo, kept));
  } catch {
    // no room there either
    pocket.set(id, photo);
  }
}

/** Null when it is not on this phone (any more). */
export async function fromShelf(id: string): Promise<Blob | null> {
  const found = await (await shelf())?.match(at(id));
  return found ? found.blob() : (pocket.get(id) ?? null);
}

/** An address the page can show; null when the picture is not on this phone. */
export async function pictureHere(id: string): Promise<string | null> {
  const known = shown.get(id);
  if (known) return known;
  const photo = await fromShelf(id).catch(() => null);
  if (!photo) return null;
  const url = URL.createObjectURL(photo);
  shown.set(id, url);
  return url;
}

function notHere(id: string) {
  pocket.delete(id);
  const url = shown.get(id);
  if (url) URL.revokeObjectURL(url);
  shown.delete(id);
}

/** Taken by mistake: gone from this phone at once. */
export async function unshelve(id: string): Promise<void> {
  notHere(id);
  await (await shelf())?.delete(at(id));
}

/**
 * Makes room: only what is still needed stays, and what was put there a moment ago, because
 * somebody may still be writing what it shows.
 */
export async function tidyShelf(needed: ReadonlySet<string>, youngerThan = A_DAY): Promise<void> {
  if (youngerThan === 0)
    for (const id of [...pocket.keys(), ...shown.keys()]) if (!needed.has(id)) notHere(id);
  const s = await shelf();
  for (const req of (await s?.keys()) ?? []) {
    if (needed.has(idAt(req.url))) continue;
    const since = Number((await s!.match(req))?.headers.get(KEPT_AT) ?? 0);
    if (Date.now() - since >= youngerThan) await s!.delete(req);
  }
}
