import { Temporal } from "temporal-polyfill";
import { channelKey } from "../pricing/defaults.js";

/**
 * What a host may tell a channel about a booking, and when (spec 08 §8.4). Booking.com takes
 * three: the guest never came, the card does not work, and, once the guest has had time to give
 * another card, cancel it because of that. The other channels take none.
 * docs: bookings-collection (Reporting API)
 */
export type ChannelReportKind = "no_show" | "invalid_card" | "cancel_invalid_card";
export type ChannelReportState = "sending" | "accepted" | "refused";

export interface ReportedStay {
  otaName: string | null;
  cancelled: boolean;
  arrivalDate: string;
  timezone: string;
  /** When it was booked: a last-minute guest has less time to give another card. */
  bookedAt: string;
  /** Rooms times nights. */
  roomNights: number;
  /** The channel passed on the guest's own card, for the property to charge. */
  hasGuestCard: boolean;
  reports: ReadonlyArray<{ kind: ChannelReportKind; state: ChannelReportState; at: string }>;
}

export interface OpenReports {
  noShow: boolean;
  invalidCard: boolean;
  /** Set once the channel knows about the card: from when the booking may be cancelled for it. */
  cancelForCard: { from: string; open: boolean } | null;
}

const NONE: OpenReports = { noShow: false, invalidCard: false, cancelForCard: null };

export function openReports(s: ReportedStay, now: Temporal.Instant): OpenReports {
  if (channelKey(s.otaName) !== "booking_com" || s.cancelled) return NONE;
  const arrival = Temporal.PlainDate.from(s.arrivalDate).toZonedDateTime(s.timezone);
  const after = (z: Temporal.ZonedDateTime): boolean =>
    Temporal.Instant.compare(now, z.toInstant()) >= 0;
  // a refused report may be sent again: what was wrong may have been put right
  const told = (kind: ChannelReportKind) =>
    s.reports.find((r) => r.kind === kind && r.state !== "refused");
  const card = told("invalid_card");
  const from = card?.state === "accepted" ? cancelFrom(s, arrival, card.at) : null;
  return {
    noShow: after(arrival) && !after(arrival.add({ hours: 48 })) && !told("no_show"),
    invalidCard: s.hasGuestCard && !after(arrival.add({ days: 1 })) && !card,
    cancelForCard:
      from && !told("cancel_invalid_card")
        ? { from: from.toString(), open: Temporal.Instant.compare(now, from) >= 0 }
        : null,
  };
}

/**
 * A guest has 24 hours to give another card. Booked within 48 hours of the arrival, 12 hours or
 * until 15:00 on the day, whichever is first, but never less than two; two for ten room nights
 * or more.
 */
function cancelFrom(
  s: ReportedStay,
  arrival: Temporal.ZonedDateTime,
  reportedAt: string,
): Temporal.Instant {
  const reported = Temporal.Instant.from(reportedAt);
  const least = reported.add({ hours: 2 });
  const lastMinute =
    Temporal.Instant.compare(
      Temporal.Instant.from(s.bookedAt),
      arrival.subtract({ hours: 48 }).toInstant(),
    ) >= 0;
  if (!lastMinute) return reported.add({ hours: 24 });
  if (s.roomNights >= 10) return least;
  const twelve = reported.add({ hours: 12 });
  const three = arrival.with({ hour: 15 }).toInstant();
  const first = Temporal.Instant.compare(twelve, three) < 0 ? twelve : three;
  return Temporal.Instant.compare(first, least) < 0 ? least : first;
}
