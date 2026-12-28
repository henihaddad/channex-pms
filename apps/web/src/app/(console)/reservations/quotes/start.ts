import type { PayNow } from "@pms/core";
import { minorToDecimal } from "@/lib/amounts";
import type { QuoteForm } from "@/server/quotes";
import type { Typed } from "./wish";

const payText = (p: PayNow): string =>
  typeof p === "string" ? p : String(Math.round(p.percentBps / 100));

/** The form as it opens: what the address says, or the quote that is being changed. */
export function startOf(
  form: QuoteForm,
  sp: Record<string, string | undefined>,
  language: string,
): Typed {
  const q = form.quote;
  if (q)
    return {
      ratePlanId: q.ratePlanId,
      arrival: q.arrivalDate,
      departure: q.departureDate,
      adults: String(q.adults),
      children: String(q.children),
      price: { typed: minorToDecimal(q.quote.roomMinor, q.quote.currency) },
      extras: Object.fromEntries(q.extras.map((e) => [e.id, e.free ? "free" : "charged"])),
      pay: payText(q.payNow),
      name: q.guest?.name ?? "",
      surname: q.guest?.surname ?? "",
      email: q.guest?.email ?? "",
      phone: q.guest?.phone ?? "",
      language: q.language,
      words: q.words ?? "",
      days: "keep",
      keepFree: q.keepFree,
      remind: q.remind,
    };
  const date = (x: string | undefined) =>
    x && /^\d{4}-\d{2}-\d{2}$/.test(x) && x >= form.today ? x : "";
  const count = (x: string | undefined, least: number) =>
    /^\d{1,2}$/.test(x ?? "") ? String(Math.max(least, Number(x))) : "";
  const home =
    form.homes.find((h) => h.roomTypeId === sp.roomTypeId) ??
    form.homes.find((h) => h.propertyId === sp.propertyId) ??
    form.homes[0];
  const [name = "", ...rest] = (sp.guest ?? "").trim().split(/\s+/);
  const arrival = date(sp.arrivalDate);
  return {
    ratePlanId: home?.ratePlanId ?? "",
    arrival,
    departure: arrival ? date(sp.departureDate) : "",
    adults: count(sp.adults, 1) || "2",
    children: count(sp.children, 0) || "0",
    price: { off: 0 },
    extras: {},
    pay: form.takesMoney ? "listing" : "nothing",
    name,
    surname: rest.join(" "),
    email: "",
    phone: "",
    language,
    words: "",
    days: "3",
    keepFree: true,
    remind: true,
  };
}
