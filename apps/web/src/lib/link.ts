/**
 * The way in of somebody who works with a link of their own (spec 02 RBAC-13). Its key stands in
 * every address below their page, so that a phone with two of them never mixes them up, and it
 * reaches the server in a header: `proxy.ts` writes it for a page, the page for what it asks later.
 */
export const LINK_HEADER = "x-pms-link";

/** `/cleaner/settings` belongs to whoever signs in; anything else there is a key, right or not. */
const BY_LINK = /^\/cleaner\/(?!settings(?:\/|$))([^/]+)/;
export const keyIn = (pathname: string): string | null => BY_LINK.exec(pathname)?.[1] ?? null;

/**
 * The same page for whoever comes by link: the phone page and its settings (`/cleaner…`), and the
 * short addresses of a notice (`/n…`). They have no others, so everything else leads to their work.
 * Without a key an address stays as it is.
 */
export function through(key: string | null, path: string): string {
  if (key === null) return path;
  const page = `/cleaner/${key}`;
  if (/^\/cleaner[/?]/.test(path)) return page + path.slice("/cleaner".length);
  return /^\/n[/?]/.test(path) ? page + path : page;
}

/** What an open page sends along so that the server knows whose it is; nothing on every other page. */
export function byLink(): Record<string, string> {
  const key = typeof window === "undefined" ? null : keyIn(window.location.pathname);
  return key === null ? {} : { [LINK_HEADER]: key };
}
