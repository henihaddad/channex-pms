/**
 * Photos taken without a signal, kept on the phone until they can be sent (OPS-6, OPS-8). The
 * browser's cache has room for them; local storage, where the day and the queue live, has not.
 */
const SHELF = "pms-photos";
const WAITING = "waiting:";
const at = (ref: string) => `/waiting-photo/${ref.slice(WAITING.length)}`;
/** Where the browser has no such cache, they last as long as the page. */
const pocket = new Map<string, Blob>();
const shelf = () => (typeof caches === "undefined" ? null : caches.open(SHELF));

export const isWaiting = (ref: string | undefined): ref is string =>
  ref?.startsWith(WAITING) ?? false;

export async function shelvePhoto(photo: Blob): Promise<string> {
  const ref = `${WAITING}${String(Date.now())}-${Math.random().toString(36).slice(2)}`;
  const s = await shelf()?.catch(() => null);
  if (s) await s.put(at(ref), new Response(photo));
  else pocket.set(ref, photo);
  return ref;
}

export async function photoFrom(ref: string): Promise<Blob | null> {
  const found = await (await shelf()?.catch(() => null))?.match(at(ref));
  return found ? found.blob() : (pocket.get(ref) ?? null);
}

export async function dropPhoto(ref: string): Promise<void> {
  pocket.delete(ref);
  await (await shelf()?.catch(() => null))?.delete(at(ref));
}
