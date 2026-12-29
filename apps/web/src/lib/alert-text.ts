import { mayHaveGone, type AlertParams, type RefundRefusal } from "@pms/core";
import {
  channelLabel,
  dayMonth,
  dayMonthYear,
  exactMoney,
  listed,
  money,
  nightRuns,
  stay,
} from "./format";
import { whyNotBack } from "./refund-words";

/** The part of a translator these sentences need: `alertsPage`. */
type Say = ((key: string, values?: Record<string, string | number>) => string) & {
  has: (key: string) => boolean;
};
export interface AlertWords {
  type: string;
  title: string;
  detail: string;
  params: AlertParams | null;
}

/**
 * An alert in the reader's language, written from its facts. One raised before the facts were
 * kept, or of a type without a sentence, shows the English it was stored with.
 */
export function alertText(
  a: AlertWords,
  t: Say,
  locale: string,
): { title: string; detail: string } {
  const p = a.params;
  if (!p || !t.has(`text.${a.type}.title`)) return { title: a.title, detail: a.detail };
  const n = (k: string): number => Number(p[k] ?? 0);
  const values: Record<string, string | number> = { ...p };
  let [title, detail] = ["title", "detail"];
  if (p["channel"] !== undefined) values["channel"] = channelLabel(String(p["channel"]));
  if (p["dates"] !== undefined) {
    const dates = String(p["dates"]).split(",").filter(Boolean);
    values["dates"] = listed(
      dates.map((d) => dayMonth(d, locale)),
      locale,
    );
    values["nights"] = nightRuns(dates, locale);
  }
  if (a.type === "sync_degraded") {
    values["count"] = n("failed") + n("conflicted");
    if (values["count"] === 0) {
      values["count"] = n("pending");
      title = "waiting";
    }
  }
  if (a.type === "statement_mismatch") {
    const currency = String(p["currency"] ?? "");
    values["statement"] = money(n("statementMinor"), currency, locale);
    values["report"] = money(n("reportMinor"), currency, locale);
    if (p["nextMinor"] !== undefined) [title, detail] = ["changed", "changedDetail"];
  }
  // what of it could be read: often that is no more than that there is one
  if (a.type === "booking_not_taken") {
    const { arrival, departure, code } = p;
    const from = [values["channel"], code ? `(\u2066${String(code)}\u2069)` : undefined];
    values["when"] =
      arrival && departure ? stay(String(arrival), String(departure), locale) : "none";
    values["who"] = from.filter((x) => x !== undefined).join(" ") || "none";
  }
  if (a.type === "barred_guest_booked" || a.type === "barred_guest_refused") {
    values["stay"] = stay(String(p["arrival"]), String(p["departure"]), locale);
    if (p["on"] !== undefined) values["on"] = dayMonth(String(p["on"]), locale);
  }
  if (a.type === "calendar_ended") {
    if (p["last"] === undefined) title = "none";
    else values["last"] = dayMonthYear(String(p["last"]), locale);
  }
  if (a.type === "refund_refused") {
    const why = String(p["why"]) as RefundRefusal;
    values["amount"] = exactMoney(n("minor"), String(p["currency"] ?? ""), locale);
    return {
      title: t(`text.${a.type}.${mayHaveGone(why) ? "unsure" : title}`, values),
      detail: whyNotBack((key) => t(`text.${a.type}.${key}`), why, p["again"] !== undefined),
    };
  }
  // only the other site can let its guest go (spec 06 §6.7a)
  if (a.type === "double_booking" && p["site"] !== undefined)
    detail = p["bookings"] ? "elsewhere" : "bothElsewhere";
  // in a place with one room a night is free or sold, never "under 40 %"
  if (a.type === "low_occupancy" && n("rooms") === 1) title = "free";
  // alerts from before 2027 do not know how often the channel used to bring something
  if (a.type === "zero_booking_channel" && n("usual") > 0) detail = "usual";
  return {
    title: t(`text.${a.type}.${title}`, values),
    detail: t(`text.${a.type}.${detail}`, values),
  };
}
