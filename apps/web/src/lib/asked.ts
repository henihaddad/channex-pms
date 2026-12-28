/** The header in which `proxy.ts` tells the server which page was asked for. */
export const ASKED_HEADER = "x-pms-asked";

/** The address as the person knows it: Next adds `_rsc` when it fetches a page for the open app. */
export function askedOf(pathname: string, search: string): string {
  if (!search) return pathname;
  const q = new URLSearchParams(search);
  if (!q.has("_rsc")) return pathname + search;
  q.delete("_rsc");
  const rest = q.toString();
  return rest ? `${pathname}?${rest}` : pathname;
}
