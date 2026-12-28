import { GUEST_ORDERS, GUEST_PILLS, type GuestOrder, type GuestPill } from "@pms/db";

/** How many guests a page of the list shows, and the most it goes up to. */
export const GUESTS_SHOWN = 50;
const MOST = 2000;

export interface GuestAddress {
  pill: GuestPill;
  order: GuestOrder;
  q?: string;
  limit: number;
}

type Said = Record<string, string | undefined>;

/**
 * The guest list somebody asks for in the address (spec 08 §8.12). An address is typed and kept:
 * what it does not say, or says wrong, is what the page starts with.
 */
export function guestAddress(said: Said): GuestAddress {
  const q = said.q?.trim().slice(0, 100);
  return {
    pill: GUEST_PILLS.find((p) => p === said.pill) ?? "all",
    order: GUEST_ORDERS.find((o) => o === said.order) ?? "latest",
    ...(q ? { q } : {}),
    limit: Math.min(Math.max(Math.trunc(Number(said.limit)) || GUESTS_SHOWN, GUESTS_SHOWN), MOST),
  };
}

/** The same list with one thing changed, without the words that say what is usual. */
export function guestHref(at: GuestAddress, over: Partial<GuestAddress> = {}): string {
  const said = guestWords({ ...at, limit: GUESTS_SHOWN, ...over });
  return said ? `/reservations/guests?${said}` : "/reservations/guests";
}

export function guestWords({ pill, order, q, limit }: GuestAddress): string {
  const words = new URLSearchParams();
  if (pill !== "all") words.set("pill", pill);
  if (order !== "latest") words.set("order", order);
  if (q) words.set("q", q);
  if (limit !== GUESTS_SHOWN) words.set("limit", String(limit));
  return words.toString();
}
