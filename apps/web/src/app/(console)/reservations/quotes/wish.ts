import type { QuoteForm } from "@/server/quotes";
import type { QuoteWishInput } from "./quotes.actions";

/** What is typed, as the fields hold it. */
export interface Typed {
  ratePlanId: string;
  arrival: string;
  departure: string;
  adults: string;
  children: string;
  /** So many percent less than the booking site, which follows the dates; or a sum of its own. */
  price: { off: number } | { typed: string };
  extras: Record<string, "charged" | "free">;
  /** `listing`, `nothing`, `all`, or a percentage. */
  pay: string;
  name: string;
  surname: string;
  email: string;
  phone: string;
  language: string;
  words: string;
  /** Days from now; `keep` leaves the end as it is. */
  days: string;
  keepFree: boolean;
  remind: boolean;
}

/** The action's input, or null while there is not enough of it. */
export function wishOf(
  v: Typed,
  form: Pick<QuoteForm, "homes" | "quote" | "extras">,
): QuoteWishInput | null {
  const home = form.homes.find((h) => h.ratePlanId === v.ratePlanId);
  if (!home || !v.arrival || !v.departure) return null;
  const sold = new Set((form.extras[home.propertyId] ?? []).map((e) => e.id));
  return {
    id: form.quote?.id ?? null,
    was: form.quote?.propertyId ?? null,
    propertyId: home.propertyId,
    ratePlanId: v.ratePlanId,
    arrivalDate: v.arrival,
    departureDate: v.departure,
    adults: Math.max(1, Math.trunc(Number(v.adults)) || 1),
    children: Math.max(0, Math.trunc(Number(v.children)) || 0),
    price: v.price,
    extras: Object.entries(v.extras)
      .filter(([id]) => sold.has(id))
      .map(([id, how]) => ({
        id,
        // the form asks whether, not how many: a quote made through the API keeps its number
        quantity: form.quote?.extras.find((e) => e.id === id)?.quantity ?? 1,
        free: how === "free",
      })),
    payNow:
      v.pay === "listing" || v.pay === "nothing" || v.pay === "all"
        ? v.pay
        : { percentBps: Number(v.pay) * 100 },
    validDays: v.days === "keep" ? null : Number(v.days),
  };
}
