import {
  amountText,
  icsFor,
  letterAsMessage,
  letterheadParams,
  moneyTalk,
  shiftDate,
  TOLD_DAYS_BEFORE,
  type Clock,
  type Crypto,
  type DomainEvent,
  type GuestTemplate,
  type Id,
  type LetterPayment,
  type Mailer,
  type PaymentProvider,
  withoutEnding,
} from "@pms/core";
import {
  askDelivery,
  asSystem,
  DrizzleBookingEngineRepository,
  DrizzleDepositRepository,
  DrizzleMessagingRepository,
  DrizzleOperationsRepository,
  DrizzlePaymentScheduleRepository,
  DrizzleTermsRepository,
  enqueueOutbox,
  listingToday,
  type StayMoney,
  type Db,
  type Tx,
} from "@pms/db";
import type { Logger } from "@pms/runtime";
import { wordsInstead } from "./asking.js";
import { stayCost } from "./booking-money.js";
import { daysOfDeposit } from "./deposit-days.js";
import { guestContact, type GuestContact } from "./guest-contact.js";

/**
 * The mails a guest gets about their own booking (spec 10 §10.6): what they booked, what it
 * costs, what is still to pay, and the link to their page. The same words and figures whether
 * they booked on the website or the host took the booking on the phone.
 */
export type GuestMail = Parameters<Mailer["send"]>[0];

/**
 * A letter about money (spec 10 §10.4d): a mail that is sent once what it says is committed, or a
 * message that stands in the guest's conversation already and goes out with it.
 */
export type MoneyLetter = GuestMail | { messageId: string };

/** Mail that follows from something already done: a failure is logged, and undoes nothing. */
export async function sendQuietly(
  deps: { mailer: Mailer; log: Pick<Logger, "error"> },
  mail: MoneyLetter | null,
): Promise<boolean> {
  if (!mail) return false;
  if ("messageId" in mail) return true;
  try {
    await deps.mailer.send(mail);
    return true;
  } catch (err) {
    deps.log.error({ template: mail.template, err }, "mail.after_commit_failed");
    return false;
  }
}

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
  return { token, url: `${withoutEnding(deps.appUrl ?? "", "/")}/guest?token=${token}` };
}

export interface GuestLetter {
  who: GuestContact;
  stay: StayMoney;
  /** What every letter about a booking carries; the letter's own words and figures come on top. */
  mail: (template: string, params: Record<string, string>) => GuestMail;
}

/**
 * Everything a letter about one booking starts from: who it goes to, in which language, whose name
 * and picture it carries, and the link to their page. Null when there is no address to write to.
 */
export async function guestLetterFor(
  deps: GuestMailDeps,
  tx: Tx,
  orgId: string,
  bookingId: string,
  /** A link that exists already, or `"when needed"`: only where answers to a mail reach nobody. */
  page: { url: string } | "always" | "when needed" = "always",
): Promise<GuestLetter | null> {
  const who = await guestContact(deps, tx, orgId, bookingId);
  const stay = await new DrizzleTermsRepository(tx, orgId).stay(bookingId);
  const to = who?.email;
  if (!who || !to || !stay) return null;
  const portalUrl =
    typeof page === "object"
      ? page.url
      : page === "always" || !who.letterhead.contact.email
        ? (await guestPageLink(deps, tx, orgId, bookingId, stay.departureDate)).url
        : null;
  return {
    who,
    stay,
    mail: (template, params) => ({
      to,
      template,
      locale: who.locale,
      params: { ...aboutStay(who, stay), ...(portalUrl ? { portalUrl } : {}), ...params },
    }),
  };
}

/** What every letter says of the host and the stay. */
const aboutStay = (who: GuestContact, stay: StayMoney): Record<string, string> => ({
  ...letterheadParams(who.letterhead),
  name: who.name,
  reference: who.reference,
  arrival: stay.arrivalDate,
  departure: stay.departureDate,
});

export interface MoneyWriter extends Pick<GuestLetter, "who" | "stay"> {
  write: (template: GuestTemplate, params: Record<string, string>) => Promise<MoneyLetter>;
}

/**
 * Whoever a booking is asked for money, thanked for it or told what became of it, where they are
 * written to (`moneyTalk`): by mail, or in their conversation on the channel. The message is written
 * in this transaction and counts for no answer of ours: whoever waits for one still does. A word
 * instead: they can't be written to at all.
 */
export async function moneyLetterFor(
  deps: GuestMailDeps,
  tx: Tx,
  orgId: string,
  bookingId: string,
  page: "always" | "when needed" = "when needed",
): Promise<MoneyWriter | "airbnb" | "no_email"> {
  const stay = await new DrizzleTermsRepository(tx, orgId).stay(bookingId);
  const talk = moneyTalk(stay?.otaName ?? null);
  if (talk === null) return "airbnb";
  if (talk === "mail") {
    const letter = await guestLetterFor(deps, tx, orgId, bookingId, page);
    if (!letter) return "no_email";
    return { ...letter, write: (t, params) => Promise.resolve(letter.mail(t, params)) };
  }
  const who = stay && (await guestContact(deps, tx, orgId, bookingId));
  if (!who) return "no_email";
  return {
    who,
    stay,
    write: async (template, params) => {
      const messaging = new DrizzleMessagingRepository(tx, orgId, deps.crypto);
      const sentAt = deps.clock.now().toString();
      const messageId = await messaging.queueGuestMessage(
        await messaging.ensureThreadForBooking(bookingId),
        {
          authorType: "automation",
          authorId: null,
          sentAt,
          body: letterAsMessage(template, who.locale, { ...aboutStay(who, stay), ...params }),
        },
      );
      await askDelivery(tx, orgId, messageId, sentAt);
      return { messageId };
    },
  };
}

/** The confirmation of a booking as it stands now (BE-7), or null when there is no address to send it to. */
export async function confirmationMail(
  deps: GuestMailDeps & { payments: PaymentProvider },
  tx: Tx,
  orgId: string,
  bookingId: string,
  portalUrl: string,
  /** They knew about the booking already: this mail says what it is now. */
  changed = false,
): Promise<GuestMail | null> {
  const letter = await guestLetterFor(deps, tx, orgId, bookingId, { url: portalUrl });
  if (!letter) return null;
  const { who, stay } = letter;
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
  const toPay = (p: { dueOn: string; amountMinor: number }): LetterPayment => ({
    on: p.dueOn,
    amount: price(p.amountMinor),
  });
  const deposit = await new DrizzleDepositRepository(tx, orgId).live(bookingId);
  const cardKept = (await schedule.savedCard(bookingId)) !== null;
  const howToPay = open.length > 0 || deposit ? await wordsInstead(deps, tx, orgId) : null;
  return letter.mail("booking_confirmation", {
    address: who.address,
    checkIn: times.checkIn,
    checkOut: times.checkOut,
    ...(changed ? { changed: "1" } : {}),
    total: price(total),
    ...(stay.receivedMinor > 0 ? { paid: price(stay.receivedMinor) } : {}),
    ...(open.length > 0 ? { toPay: JSON.stringify(open.map(toPay)) } : {}),
    ...(cardKept ? { cardKept: "1" } : {}),
    ...(onSite > 0 ? { onSite: price(onSite) } : {}),
    ...(howToPay ? { howToPay } : {}),
    ...(deposit?.state === "asked"
      ? {
          deposit: price(deposit.amountMinor),
          depositOn: daysOfDeposit(deps, deposit, cardKept && deposit.createdBy === null).opensOn,
        }
      : {}),
    ics: icsFor({
      bookingId,
      now: deps.clock.now().toString(),
      propertyTitle: who.propertyTitle,
      address: who.address,
      arrivalDate: stay.arrivalDate,
      departureDate: stay.departureDate,
      checkInTime: times.checkIn,
      checkOutTime: times.checkOut,
      reference: who.reference,
      portalUrl,
    }),
  });
}

/**
 * A confirmation that says how to pay has asked for whatever is due by now (spec 10 §10.4c), and one
 * that names the days a card is charged has announced the charges of the next days. The letters of
 * those days would say the same again a quarter of an hour later, so this one counts as the first.
 */
export async function countAsAsked(
  deps: { clock: Clock },
  tx: Tx,
  orgId: string,
  bookingId: string,
  mail: GuestMail,
): Promise<void> {
  const { howToPay, cardKept } = mail.params;
  if (!howToPay && !cardKept) return;
  const stay = await new DrizzleTermsRepository(tx, orgId).stay(bookingId);
  if (!stay) return;
  const today = (await listingToday(tx, stay.propertyId, deps.clock)).toString();
  const soon = shiftDate(today, TOLD_DAYS_BEFORE);
  const schedule = new DrizzlePaymentScheduleRepository(tx, orgId);
  for (const p of (await schedule.list(bookingId)).filter((x) => x.state === "scheduled")) {
    if (howToPay && p.asks === 0 && p.dueOn <= today)
      await schedule.asked(p.id, deps.clock.now().toString());
    if (cardKept && p.dueOn > today && p.dueOn <= soon) await schedule.told(p.id, p);
  }
}

/** What a guest is told when their booking is off: what is kept, and what goes back to them. */
export async function cancellationMail(
  deps: GuestMailDeps,
  tx: Tx,
  orgId: string,
  bookingId: string,
  c: { feeMinor: number; backMinor: number },
): Promise<GuestMail | null> {
  const letter = await guestLetterFor(deps, tx, orgId, bookingId);
  if (!letter) return null;
  const { who, stay, mail } = letter;
  const price = (minor: number): string => amountText(minor, stay.currency, who.locale);
  return mail("booking_cancelled", {
    ...(c.feeMinor > 0 ? { fee: price(c.feeMinor) } : {}),
    ...(c.backMinor > 0 ? { back: price(c.backMinor) } : {}),
  });
}

/**
 * Write to the guest once this transaction is committed: a booking taken by staff, one whose dates
 * changed, one that is cancelled, or "send it again".
 */
export async function askConfirmation(
  deps: { clock: Clock },
  tx: Tx,
  orgId: string,
  bookingId: string,
  about: { changed?: boolean; cancelled?: { feeMinor: number; backMinor: number } } = {},
): Promise<void> {
  const now = deps.clock.now();
  await enqueueOutbox(tx, {
    type: "guest.confirmation",
    orgId: orgId as Id,
    aggregate: { kind: "booking", id: bookingId as Id },
    payload: {
      bookingId,
      ...(about.changed ? { changed: true } : {}),
      ...(about.cancelled ? { cancelled: about.cancelled } : {}),
    },
    occurredAt: now.toString(),
    dedupeKey: `guest.confirmation:${bookingId}:${String(now.epochMilliseconds)}`,
  });
}

/** Consumer of `guest.confirmation`. The link is made here, so the outbox never holds one. */
export async function sendConfirmation(
  deps: GuestMailDeps & { db: Db; payments: PaymentProvider; mailer: Mailer; log: Logger },
  event: DomainEvent,
): Promise<boolean> {
  const { bookingId, changed, cancelled } = event.payload as {
    bookingId: string;
    changed?: boolean;
    cancelled?: { feeMinor: number; backMinor: number };
  };
  const mail = await asSystem(deps.db, event.orgId, async (tx) => {
    const stay = await new DrizzleTermsRepository(tx, event.orgId).stay(bookingId);
    if (!stay) return null;
    if (cancelled)
      return stay.status === "cancelled"
        ? cancellationMail(deps, tx, event.orgId, bookingId, cancelled)
        : null;
    if (stay.status === "cancelled") return null;
    const { url } = await guestPageLink(deps, tx, event.orgId, bookingId, stay.departureDate);
    return confirmationMail(deps, tx, event.orgId, bookingId, url, changed === true);
  });
  if (!mail) {
    deps.log.info({ bookingId }, "guest.confirmation.nobody_to_write_to");
    return false;
  }
  await deps.mailer.send(mail);
  await asSystem(deps.db, event.orgId, (tx) =>
    countAsAsked(deps, tx, event.orgId, bookingId, mail),
  );
  return true;
}
