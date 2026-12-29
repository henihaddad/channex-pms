import { nobodyCame } from "@pms/core";
import type { GuestListRow, ReservationRow } from "@pms/db";
import type { PaletteFound } from "@/components/ui/command-palette";
import { asWritten, channelLabel, dayMonth, daysFrom, money } from "@/lib/format";
import type { Found } from "@/server/palette";
import { guestLine, nameOf, type T } from "./reservations/guests/words";

/** The texts of `nav.palette.rows`, `guests` and `properties.states`, and the reader's language. */
export interface PaletteWords {
  row: T;
  guest: T;
  state: T;
  locale: string;
}

const dotted = (parts: ReadonlyArray<string | false | null | undefined>): string =>
  parts.filter(Boolean).join(" · ");

/** What ⌘K shows (design canvas ⌘K board): who it is, then their stays, then places. */
export function paletteRows(found: Found, say: PaletteWords): PaletteFound {
  const { guests, reservations, properties, today } = found;
  const { locale } = say;
  return {
    guests: guests.map((g) => ({
      id: g.id,
      title: nameOf(g, say.guest),
      subtitle: dotted([
        g.barred && say.guest("barred"),
        guestLine(g, today, say.guest, locale),
        g.note && say.guest("note", { note: asWritten([g.note], locale) }),
      ]),
      href: `/reservations/guests/${g.id}`,
      initials: initials(g.name),
    })),
    reservations: reservations.map((r) => ({
      id: r.id,
      title: nameOf({ name: r.guestFullName }, say.guest),
      inline: `${r.propertyTitle} · ${dayMonth(r.arrivalDate, locale)}–${dayMonth(r.departureDate, locale)}`,
      subtitle: stayLine(r, today, say),
      href: `/reservations/${r.id}`,
      initials: initials(r.guestFullName),
    })),
    properties: properties.map((p) => ({
      id: p.id,
      title: p.title,
      subtitle: say.state(p.state),
      href: `/properties/${p.id}`,
      initials: p.title.charAt(0).toUpperCase(),
    })),
    first: guests[0] ? actionsFor(guests[0], found, say.guest) : null,
  };
}

/** What can be done for the guest who fits best, without opening their page first. */
function actionsFor(g: GuestListRow, found: Found, t: T): NonNullable<PaletteFound["first"]> {
  // where they stayed last is the likely place to book again
  const stay = found.reservations.find((r) => r.id === g.bookingId);
  const at = new URLSearchParams({
    guestId: g.id,
    ...(stay ? { propertyId: stay.propertyId } : {}),
  });
  return {
    name: g.name || t("thisGuest"),
    conversation: found.conversation && `/inbox?view=all&thread=${found.conversation}`,
    booking: found.mayBookAgain && !g.barred ? `/reservations/new?${at.toString()}` : null,
  };
}

/** Where it was booked and what is open: the money first, then when they come. */
function stayLine(r: ReservationRow, today: string, { row, locale }: PaletteWords): string {
  const missed = nobodyCame(r.stayStates);
  const off = missed || r.status === "cancelled";
  return dotted([
    channelLabel(r.otaName, row("direct")),
    r.otaReservationCode,
    row(missed ? "noShow" : off ? "cancelled" : "confirmed"),
    r.balanceMinor > 0
      ? row("due", { amount: money(r.balanceMinor, r.currency, locale) })
      : !off && whenWords(r, today, row),
  ]);
}

function whenWords(r: ReservationRow, today: string, row: T): string {
  const until = daysFrom(today, r.arrivalDate);
  if (until > 0) return row("arrivesIn", { n: until });
  if (until === 0) return row("arrivesToday");
  return row(daysFrom(today, r.departureDate) > 0 ? "inHouse" : "checkedOut");
}

const initials = (name: string): string =>
  name
    .split(/\s+/)
    .map((w) => w.charAt(0))
    .join("")
    .slice(0, 2)
    .toUpperCase();
