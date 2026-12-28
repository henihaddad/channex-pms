import {
  answersAGuest,
  MOMENTS,
  type AutomationTrigger,
  type Hours,
  type RunReason,
} from "@pms/core";
import { listed, moment } from "@/lib/format";
import { ALL_FIELDS, plainField, type FieldWords } from "@/lib/text-fields";
import type { GuestLook, LookedMessage } from "@/server/automatic";

/** A translator of the `automatic` words. */
export type Say = (key: string, values?: Record<string, string | number>) => string;

export const fieldWords = (t: Say): FieldWords => ({
  label: (field) => t(`fields.${field}`),
  ifAny: (label) => t("ifAny", { label }),
});

/** Where each message stands in a stay, in the order guests live through it. */
export const PHASES: ReadonlyArray<{
  key: "booking" | "before" | "during" | "after" | "writes";
  triggers: readonly AutomationTrigger[];
}> = [
  { key: "booking", triggers: ["booking_confirmed", "booking_cancelled"] },
  { key: "before", triggers: ["before_arrival", "access_window", "place_ready"] },
  { key: "during", triggers: ["checked_in", "after_arrival", "mid_stay", "checkout_day"] },
  { key: "after", triggers: ["after_departure"] },
  { key: "writes", triggers: ["inquiry_received", "message_outside_hours"] },
];

interface When {
  trigger: AutomationTrigger;
  offsetDays: number | null;
  atLocalTime: string | null;
  quietHours: Hours | null;
}

/** "The day before arrival, 15:00" */
export function whenWords(t: Say, m: When): string {
  const spec = MOMENTS[m.trigger];
  // the hour of the code itself decides, where the host has chosen none
  if (m.trigger === "access_window" && m.offsetDays === null && m.atLocalTime === null)
    return t("when.access_open");
  return t(`when.${m.trigger}`, {
    n: Math.abs(m.offsetDays ?? spec.days?.usual ?? 0),
    time: m.atLocalTime ?? spec.time ?? "",
    from: m.quietHours?.from ?? "",
    to: m.quietHours?.to ?? "",
  });
}

/** What a message lacks, as people say it: "Parking and House rules". */
export function lackWords(t: Say, fields: readonly string[], locale: string): string {
  const said = fields.map((name) => {
    const field = plainField(name);
    if (ALL_FIELDS.includes(field)) return t(`fields.${field}`);
    return t(
      field === "guest.email"
        ? "lacks.guest_email"
        : field === "text"
          ? "lacks.text"
          : "lacks.other",
    );
  });
  return listed([...new Set(said)], locale);
}

/** Where somebody fills it in; null for what nobody can. */
export function fillHref(
  name: string,
  at: { propertyId: string | null; bookingId: string | null },
): string | null {
  const field = plainField(name);
  const [section] = field.split(".");
  const place = at.propertyId && `/properties/${at.propertyId}`;
  if (field === "property.contact_phone" || section === "host") return "/settings/guest-emails";
  if (section === "guide" || field.startsWith("unit.wifi")) return place && `${place}/guide`;
  if (section === "access" || field === "unit.access_instructions")
    return place && `/properties/getting-in?propertyId=${at.propertyId}`;
  if (section === "property") return place;
  return at.bookingId && `/reservations/${at.bookingId}`;
}

/** Why a message did not go out, or does not go to this guest: "they booked after this moment". */
export function reasonWords(t: Say, r: RunReason, locale: string): string {
  const fields = lackWords(t, r.fields, locale);
  if (r.late) return t(`late.${r.why}`, { fields });
  if (r.why === "stopped" || r.why === "question" || r.why === "one_a_day" || r.why === "missing")
    return t(`holds.${r.why}`, { fields });
  return t(`why.${r.why}`, { fields });
}

/** What became of a message for one guest, or what will: the words, and how they look. */
export interface Fate {
  text: string;
  tone: "sent" | "soon" | "waiting" | "failed" | "off" | "never";
}
export function fateOf(
  t: Say,
  m: LookedMessage,
  look: GuestLook,
  locale: string,
  /** It is being written: what it does once it is switched on. */
  draft = false,
): Fate {
  const at = (when: string): string => moment(when, locale, look.timezone);
  const planned = new Date(m.plannedMs).toISOString();
  if (m.run && m.run.state === "sent") {
    if (m.run.delivery === "failed") return { text: t("fate.undelivered"), tone: "failed" };
    if (m.run.delivery === "queued") return { text: t("fate.leaving"), tone: "sent" };
    return { text: t("fate.sent", { when: at(m.run.at) }), tone: "sent" };
  }
  if (m.run && m.run.state === "skipped")
    return {
      text: m.run.reason ? reasonWords(t, m.run.reason, locale) : t("fate.dropped"),
      tone: "never",
    };
  const s = m.step;
  if (s?.do === "never")
    return { text: reasonWords(t, { why: s.why, late: false, fields: [] }, locale), tone: "never" };
  if (!m.enabled && !draft)
    return { text: t(m.past ? "fate.offPast" : "fate.off", { when: at(planned) }), tone: "off" };
  if (!s) {
    // a draft no stay says the moment of, or for a guest it does not go to
    if (answersAGuest(m.trigger)) return { text: t("fate.whenAsked"), tone: "soon" };
    if (m.trigger === "booking_cancelled") return { text: t("fate.whenCancelled"), tone: "soon" };
    return { text: t("fate.notHere"), tone: "never" };
  }
  switch (s.do) {
    case "wait":
      return { text: t("fate.goes", { when: at(new Date(s.atMs).toISOString()) }), tone: "soon" };
    case "send":
      // whoever switches it on is asked about these guests first (AUTO-10)
      if (!m.enabled) return { text: t("fate.asked", { when: at(planned) }), tone: "soon" };
      return { text: t("fate.now"), tone: "soon" };
    case "expect":
      return { text: t(`expects.${s.why}`), tone: "soon" };
    case "hold":
      return {
        text: t(`holds.${s.why}`, { fields: lackWords(t, s.fields, locale) }),
        tone: "waiting",
      };
  }
}
