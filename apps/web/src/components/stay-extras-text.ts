import type { StayOffer, StayOfferKind, WhyClosed } from "@pms/core";
import type { StayExtraRow } from "@pms/db";
import type { ExtraWish } from "@pms/jobs";
import { clock, day } from "../lib/format";

/**
 * What guests add to a stay (spec 10 §10.5a), put into words once for the guest page, the
 * reservation, the conversation and the list of requests.
 */
export type SayExtras = (key: string, values?: Record<string, string | number>) => string;

/** Only the facts of an order: a preview has no row yet. */
export type ExtraFacts = Pick<
  StayExtraRow,
  "kind" | "name" | "quantity" | "time" | "day" | "side" | "nightly"
>;

/** "check-in from 13:00 on Sat 10 Oct", "2 more nights", "Breakfast × 2" */
export function wishText(e: ExtraFacts, t: SayExtras, locale: string): string {
  if (e.kind === "extra")
    return e.quantity > 1 ? `${e.name ?? ""} × ${String(e.quantity)}` : (e.name ?? "");
  if (e.kind === "extra_night") return t("wish.extra_night", { nights: e.quantity });
  return t(`wish.${e.kind}`, {
    time: clock(e.time ?? ""),
    day: e.day ? day(e.day, locale) : "",
  });
}

/** Why something is not on offer, for the team. */
export function whyText(why: WhyClosed, t: SayExtras, locale: string): string {
  switch (why.kind) {
    case "agreed":
      return t("why.agreed", { at: why.at });
    case "too_early":
      return t("why.too_early", { opens: day(why.opens, locale) });
    case "guests_leave":
      return t("why.guests_leave", { at: why.at, ready: why.ready });
    case "guests_arrive":
      return t("why.guests_arrive", { at: why.at, latest: why.latest });
    default:
      return t(`why.${why.kind}`);
  }
}

/** The same in a few words, for a cell of a table. */
export const whyShort = (why: WhyClosed, t: SayExtras): string =>
  why.kind === "guests_leave"
    ? t("short.guests_leave", { ready: why.ready })
    : why.kind === "guests_arrive"
      ? t("short.guests_arrive", { latest: why.latest })
      : why.kind === "agreed"
        ? t("why.agreed", { at: why.at })
        : why.kind === "too_early"
          ? "—"
          : t(`short.${why.kind}`);

/** The reasons a guest is told; a closed offer with another reason is not shown to them at all. */
export function guestWhy(why: WhyClosed, t: SayExtras, locale: string): string | null {
  switch (why.kind) {
    case "guests_leave":
    case "guests_arrive":
      return whyText(why, t, locale);
    case "too_early":
      return t("guest.too_early", { opens: day(why.opens, locale) });
    case "blocked":
    case "nights_taken":
      return t(`guest.${why.kind}`);
    default:
      return null;
  }
}

const byNewest = (a: StayExtraRow, b: StayExtraRow) => b.requestedAt.localeCompare(a.requestedAt);

/** The orders of one kind that still say something about the stay as it is now. */
export function ordersOf(
  kind: StayOfferKind,
  orders: readonly StayExtraRow[],
): { agreed: StayExtraRow | null; waiting: StayExtraRow | null; declined: StayExtraRow | null } {
  const now = orders
    .filter((o) => o.kind === kind)
    .filter(
      (o) =>
        kind === "extra_night" ||
        o.day === (kind === "early_check_in" ? o.arrivalDate : o.departureDate),
    )
    .sort(byNewest);
  const waiting = now.find((o) => o.state === "requested") ?? null;
  return {
    agreed: now.find((o) => o.state === "confirmed") ?? null,
    waiting,
    // a no is news until the guest asks for something else
    declined: now[0]?.state === "declined" ? now[0] : null,
  };
}

/** The value of a radio of the guest page and of the team's form, and what it stands for. */
export const optionValue = (o: { time: string } | { side: "before" | "after"; nights: number }) =>
  "time" in o ? o.time : `${o.side}:${String(o.nights)}`;

/** The other way round: what a form asked for, `null` when it is none of ours. */
export function wishFrom(kind: string, pick: string, quantity = 1): ExtraWish | null {
  if (kind === "extra") return pick ? { kind, extraId: pick, quantity } : null;
  if (kind === "extra_night") {
    const [side, nights] = pick.split(":");
    if (side !== "before" && side !== "after") return null;
    const n = Number(nights);
    return Number.isInteger(n) && n > 0 ? { kind, side, nights: n } : null;
  }
  if (kind !== "early_check_in" && kind !== "late_check_out") return null;
  return /^\d{2}:\d{2}$/.test(pick) ? { kind, time: pick } : null;
}

/** Whether the guest page has anything to show for this offer. */
export const guestSees = (
  offer: StayOffer,
  orders: readonly StayExtraRow[],
  t: SayExtras,
  locale: string,
): boolean => {
  const { agreed, waiting } = ordersOf(offer.kind, orders);
  if (offer.state === "open" || waiting) return true;
  if (agreed) return offer.why.kind !== "over" && offer.why.kind !== "cancelled";
  return guestWhy(offer.why, t, locale) !== null;
};

/** The two moments a message about extras is worth sending, and the rule that does it. */
export const OFFER_MESSAGES = {
  arrival: { trigger: "before_arrival", offsetDays: 3, atLocalTime: "10:00" },
  departure: { trigger: "before_departure", offsetDays: 1, atLocalTime: "17:00" },
} as const;
export type OfferMessage = keyof typeof OFFER_MESSAGES;
