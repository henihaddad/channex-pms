import { icsFor, type Clock, type Crypto, type DomainEvent, type Id, type Mailer } from "@pms/core";
import {
  asSystem,
  DrizzleBookingEngineRepository,
  DrizzleOperationsRepository,
  DrizzlePaymentScheduleRepository,
  DrizzleTermsRepository,
  enqueueOutbox,
  type Db,
  type Tx,
} from "@pms/db";
import type { Logger } from "@pms/runtime";
import { amountText } from "./amount-text.js";
import { stayCost } from "./booking-money.js";
import { guestContact } from "./guest-contact.js";

/**
 * The mails a guest gets about their own booking (spec 10 §10.6): what they booked, what it
 * costs, what is still to pay, and the link to their page. The same words and figures whether
 * they booked on the website or the host took the booking on the phone.
 */
export type GuestMail = Parameters<Mailer["send"]>[0];

export interface GuestMailDeps {
  crypto: Crypto;
  clock: Clock;
  /** Public base URL, for the address of the guest's page. */
  appUrl?: string;
}

/** The page of a booking stays open this long after the guest has left: invoice, review, forgotten things. */
const PAGE_DAYS_AFTER = 30;

/** A new link to the guest's own page. Only its hash is kept, so an earlier link cannot be shown again. */
export async function guestPageLink(
  deps: GuestMailDeps,
  tx: Tx,
  orgId: string,
  bookingId: string,
  departureDate: string,
): Promise<{ token: string; url: string }> {
  const token = deps.crypto.randomToken(32);
  await new DrizzleBookingEngineRepository(tx, orgId, deps.crypto).createGuestSession(
    bookingId,
    deps.crypto.sha256Hex(token),
    new Date(Date.parse(`${departureDate}T00:00:00Z`) + PAGE_DAYS_AFTER * 86_400_000).toISOString(),
  );
  return { token, url: `${(deps.appUrl ?? "").replace(/\/+$/, "")}/guest?token=${token}` };
}

/** The confirmation of a booking as it stands now (BE-7), or null when there is no address to send it to. */
export async function confirmationMail(
  deps: GuestMailDeps,
  tx: Tx,
  orgId: string,
  bookingId: string,
  portalUrl: string,
  /** They knew about the booking already: this mail says what it is now. */
  changed = false,
): Promise<GuestMail | null> {
  const who = await guestContact(deps, tx, orgId, bookingId);
  const stay = await new DrizzleTermsRepository(tx, orgId).stay(bookingId);
  if (!who?.email || !stay) return null;
  const times = await new DrizzleOperationsRepository(tx, orgId).stayTimes(
    who.propertyId,
    bookingId,
  );
  const schedule = new DrizzlePaymentScheduleRepository(tx, orgId);
  const open = (await schedule.list(bookingId)).filter((p) => p.state === "scheduled");
  const total = stayCost(stay);
  const planned = open.reduce((n, p) => n + p.amountMinor, 0);
  const onSite = Math.max(0, total - stay.receivedMinor - planned);
  const price = (minor: number): string => amountText(minor, stay.currency, who.locale);
  return {
    to: who.email,
    template: "booking_confirmation",
    locale: who.locale,
    params: {
      name: who.name,
      brand: who.brand,
      property: who.propertyTitle,
      address: who.address,
      arrival: stay.arrivalDate,
      departure: stay.departureDate,
      checkIn: times.checkIn,
      checkOut: times.checkOut,
      reference: who.reference,
      ...(changed ? { changed: "1" } : {}),
      total: price(total),
      ...(stay.receivedMinor > 0 ? { paid: price(stay.receivedMinor) } : {}),
      ...(open[0] ? { nextAmount: price(open[0].amountMinor), nextDate: open[0].dueOn } : {}),
      ...((await schedule.savedCard(bookingId)) ? { cardKept: "1" } : {}),
      ...(onSite > 0 ? { onSite: price(onSite) } : {}),
      portalUrl,
      ics: icsFor({
        uid: `${bookingId}@channex-pms`,
        propertyTitle: who.propertyTitle,
        address: who.address,
        arrivalDate: stay.arrivalDate,
        departureDate: stay.departureDate,
        checkInTime: times.checkIn,
        checkOutTime: times.checkOut,
        reference: who.reference,
        portalUrl,
      }),
    },
  };
}

/**
 * Send the guest their confirmation once this transaction is committed: a booking taken by staff,
 * one whose dates changed, or "send it again".
 */
export async function askConfirmation(
  deps: { clock: Clock },
  tx: Tx,
  orgId: string,
  bookingId: string,
  about: { changed?: boolean } = {},
): Promise<void> {
  const now = deps.clock.now();
  await enqueueOutbox(tx, {
    type: "guest.confirmation",
    orgId: orgId as Id,
    aggregate: { kind: "booking", id: bookingId as Id },
    payload: { bookingId, ...(about.changed ? { changed: true } : {}) },
    occurredAt: now.toString(),
    dedupeKey: `guest.confirmation:${bookingId}:${String(now.epochMilliseconds)}`,
  });
}

/** Consumer of `guest.confirmation`. The link is made here, so the outbox never holds one. */
export async function sendConfirmation(
  deps: GuestMailDeps & { db: Db; mailer: Mailer; log: Logger },
  event: DomainEvent,
): Promise<boolean> {
  const { bookingId, changed } = event.payload as { bookingId: string; changed?: boolean };
  const mail = await asSystem(deps.db, event.orgId, async (tx) => {
    const stay = await new DrizzleTermsRepository(tx, event.orgId).stay(bookingId);
    if (!stay || stay.status === "cancelled") return null;
    const { url } = await guestPageLink(deps, tx, event.orgId, bookingId, stay.departureDate);
    return confirmationMail(deps, tx, event.orgId, bookingId, url, changed === true);
  });
  if (!mail) {
    deps.log.info({ bookingId }, "guest.confirmation.nobody_to_write_to");
    return false;
  }
  await deps.mailer.send(mail);
  return true;
}
