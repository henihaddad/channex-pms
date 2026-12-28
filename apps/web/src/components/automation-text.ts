import type { AutomationTrigger } from "@pms/core";

/** `useTranslations("inbox")`, on the server or in the browser. */
export type SayInbox = (key: string, values?: Record<string, string | number>) => string;

const PLAIN: Record<string, string> = {
  "rule disabled": "off",
  "property kill switch (AUTO-6)": "stopped",
  "guest replied; handed over to a human (AUTO-3)": "replied",
  "no access credential yet": "noCode",
  "before the access window": "tooEarly",
  "template missing": "noText",
  "template or booking missing": "noText",
  "nothing to offer for this stay": "nothing",
  "no link to the guest page on this channel": "noPage",
  "the door code waits for the online check-in": "waits",
  "no online check-in for this stay": "noCheckIn",
  "nothing to pay by a link for this stay": "noPay",
};

/**
 * Why a rule sent nothing (spec 09 §9.5), in the host's language: the run log keeps a short
 * English reason, and one this version does not know yet is shown as it was written.
 */
export function runReason(reason: string | null, t: SayInbox): string | null {
  if (!reason) return null;
  const plain = PLAIN[reason];
  if (plain) return t(`auto.why.${plain}`);
  const missing = /^missing variables: (.+)$/.exec(reason)?.[1];
  if (missing) return t("auto.why.missing", { fields: missing });
  const limit = /^(daily|stay) limit (\d+) reached/.exec(reason);
  if (limit) return t(`auto.why.${limit[1] ?? ""}`, { n: Number(limit[2]) });
  return reason;
}

export interface RuleMoment {
  trigger: AutomationTrigger;
  offsetDays?: number;
  atLocalTime?: string;
}

/** When a rule sends its message, as a host says it: "3 days before, 10:00". */
export function ruleMoment(r: RuleMoment, t: SayInbox): string {
  const n = Math.abs(r.offsetDays ?? 1);
  const when = (key: string, values?: Record<string, number>) => t(`auto.when.${key}`, values);
  const base = (() => {
    switch (r.trigger) {
      case "booking_confirmed":
        return when("immediately");
      case "before_arrival":
        return n === 0 ? when("dayOf") : when("daysBefore", { n });
      case "access_window":
        return when("access");
      case "checked_in":
        return when("checkIn");
      case "after_arrival":
        return n === 0 ? when("dayOf") : when("daysAfterArrival", { n });
      case "mid_stay":
        return when("midStay");
      case "before_departure":
        return n === 0 ? when("checkout") : when("daysBeforeLeaving", { n });
      case "checkout_day":
        return when("checkout");
      case "after_departure":
        return n === 0 ? when("after") : when("daysAfter", { n });
      case "inquiry_received":
        return when("inquiry");
      case "message_outside_hours":
        return when("outside");
      case "booking_cancelled":
        return when("cancelled");
      default:
        return r.trigger;
    }
  })();
  return r.atLocalTime ? t("auto.when.at", { when: base, time: r.atLocalTime }) : base;
}
