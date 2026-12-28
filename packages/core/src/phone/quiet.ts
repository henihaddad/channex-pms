import { Temporal } from "temporal-polyfill";
import type { PhoneSetting, RingKind } from "./types.js";

const HOUR = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Hours somebody can choose: both given, both on the clock, and not the same. */
export const quietHours = (from: string, to: string): PhoneSetting["quiet"] =>
  HOUR.test(from) && HOUR.test(to) && from !== to ? { from, to } : null;

/** When the quiet hours that are on now end; null when nobody asked for quiet at this moment. */
export function quietUntil(
  { quiet, timezone }: Pick<PhoneSetting, "quiet" | "timezone">,
  nowIso: string,
): string | null {
  if (!quiet) return null;
  const now = Temporal.Instant.from(nowIso).toZonedDateTimeISO(timezone);
  const clock = now.toPlainTime().toString({ smallestUnit: "minute" });
  const overnight = quiet.from > quiet.to;
  const evening = overnight && clock >= quiet.from;
  const inside = overnight ? evening || clock < quiet.to : clock >= quiet.from && clock < quiet.to;
  if (!inside) return null;
  return now
    .toPlainDate()
    .add({ days: evening ? 1 : 0 })
    .toZonedDateTime({ timeZone: timezone, plainTime: Temporal.PlainTime.from(quiet.to) })
    .toInstant()
    .toString();
}

/** Whether somebody wants to hear about this at all. */
export const wantsRing = (setting: PhoneSetting, kind: RingKind): boolean =>
  setting[
    ({ booking: "bookings", change: "changes", message: "messages", notice: "notices" } as const)[
      kind
    ]
  ];
