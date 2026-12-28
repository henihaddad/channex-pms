import { hasBookingRules, type BookingRules } from "@pms/core";

/** The strings of `rulesPage`, from the server or the browser. */
type Words = (key: string, values?: Record<string, string | number>) => string;

export const RULE_PARTS = ["notice", "window", "gap", "keep"] as const;
export type RulePart = (typeof RULE_PARTS)[number];

/** 18 as "18:00": the hour on the clock at the place, the same in every language. */
export const hourText = (hour: number): string => `${String(hour).padStart(2, "0")}:00`;

/** A place's rules, one short phrase each; empty when guests can book any free night. */
export function ruleList(
  rules: BookingRules,
  t: Words,
  parts: ReadonlySet<RulePart> = new Set(RULE_PARTS),
): string[] {
  const { noticeDays: days, noticeUntil: until, windowMonths, gapNights, keepRooms } = rules;
  const time = until === null ? "" : hourText(until);
  if (!hasBookingRules(rules)) return [];
  return [
    ...(parts.has("notice") && days === 0 && until !== null ? [t("word.sameDay", { time })] : []),
    ...(parts.has("notice") && days > 0
      ? [until === null ? t("word.notice", { days }) : t("word.noticeUntil", { days, time })]
      : []),
    ...(parts.has("window") && windowMonths !== null
      ? [t("word.window", { months: windowMonths })]
      : []),
    ...(parts.has("gap") && gapNights > 0 ? [t("word.gap", { nights: gapNights })] : []),
    ...(parts.has("keep") && keepRooms > 0
      ? [
          rules.releaseDays === null
            ? t("word.keep", { rooms: keepRooms })
            : rules.releaseDays === 0
              ? t("word.keepToday", { rooms: keepRooms })
              : t("word.keepUntil", { rooms: keepRooms, days: rules.releaseDays }),
        ]
      : []),
  ];
}

/** The rules with the chosen parts taken from others: what "use for other places" saves there. */
export function withParts(
  own: BookingRules,
  from: BookingRules,
  parts: ReadonlySet<RulePart>,
): BookingRules {
  return {
    ...own,
    ...(parts.has("notice") ? { noticeDays: from.noticeDays, noticeUntil: from.noticeUntil } : {}),
    ...(parts.has("window") ? { windowMonths: from.windowMonths } : {}),
    ...(parts.has("gap") ? { gapNights: from.gapNights } : {}),
    ...(parts.has("keep") ? { keepRooms: from.keepRooms, releaseDays: from.releaseDays } : {}),
  };
}

export const sameRules = (a: BookingRules, b: BookingRules): boolean =>
  a.noticeDays === b.noticeDays &&
  a.noticeUntil === b.noticeUntil &&
  a.windowMonths === b.windowMonths &&
  a.gapNights === b.gapNights &&
  a.keepRooms === b.keepRooms &&
  // when nothing is kept, until when says nothing
  (a.keepRooms === 0 || a.releaseDays === b.releaseDays);
