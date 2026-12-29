"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { localToInstant, STUCK_STEPS } from "@pms/core";
import {
  askConfirmation,
  askForPayment,
  cancelPayment,
  chargeKeptCard,
  giveBack,
  seeToMoney,
  type AskOutcome,
  type GivenBack,
  type StuckEnd,
} from "@pms/jobs";
import { parsePrice } from "@/components/calendar-price";
import { HANDED_OVER } from "@/lib/deposit-words";
import { engineDeps } from "@/server/booking-engine";
import {
  addCharge,
  askWhenDue,
  linkTo,
  newRequest,
  plannedOf,
  recordPayment,
  removeCharge,
  stuckMoney,
  type NewCharge,
  type NewPayment,
} from "@/server/booking-money";
import { aboutBooking, assertBookingInProperty, bookingCurrency } from "@/server/booking-scope";
import { container } from "@/server/container";
import { whyNotAsked, whyNotCharged, whyNotSent } from "@/server/money-words";
import { dayOfPage } from "@/server/portfolio-day";
import { withPermission, type ActorCtx } from "@/server/with-permission";

/**
 * What the Money card does (spec 08 §8.9, 10 §10.4b). Whatever talks to the processor or the
 * mail server runs after the transaction that allowed it (ADR-0007). A refusal is an answer in
 * words, never an exception: the dialog stays open with what was typed. Writing down money that
 * came in and asking for some move nothing, so they are work on the bill (`folio:update`);
 * charging a card and giving money back are not, and ask for the password again.
 */
export type MoneyDone =
  | {
      ok: true;
      url?: string;
      asked?: Exclude<AskOutcome, "closed">;
      /** What became of money that was given back. */
      back?: GivenBack;
      /** What became of money that had not reached the guest. */
      end?: Exclude<StuckEnd["state"], "refused">;
      password?: never;
    }
  | { ok: false; error: string; password?: true };

const movesMoney = {
  ...aboutBooking,
  stepUp: true,
  passwordNeeded: { ok: false, error: "", password: true },
} as const;

const words = (locale: string) => getTranslations({ locale, namespace: "reservations.pay" });
const refresh = (fd: FormData) => revalidatePath(`/reservations/${String(fd.get("bookingId"))}`);
const text = (fd: FormData, name: string) => String(fd.get(name) ?? "").trim();
const optional = (fd: FormData, name: string) => text(fd, name) || null;
const handedOver = (fd: FormData) => HANDED_OVER.find((m) => m === text(fd, "method"));
const doneOr = (error: string | null): MoneyDone =>
  error === null ? { ok: true } : { ok: false, error };

/** The amount as typed, in the booking's currency; an error in words when it is not one. */
async function typedAmount(
  ctx: ActorCtx,
  fd: FormData,
): Promise<{ bookingId: string; currency: string; amountMinor: number } | string> {
  const bookingId = await assertBookingInProperty(ctx, fd);
  const currency = await bookingCurrency(ctx, bookingId);
  const amountMinor = parsePrice(text(fd, "amount"), currency);
  if (amountMinor === null || amountMinor === 0) return (await words(ctx.locale))("badAmount");
  return { bookingId, currency, amountMinor };
}

export const recordPaymentAction = withPermission<[FormData], MoneyDone>(
  "folio:update",
  aboutBooking,
  async (ctx, fd) => {
    const a = await typedAmount(ctx, fd);
    if (typeof a === "string") return { ok: false, error: a };
    const day = text(fd, "date");
    const { today, zone } = await dayOfPage(ctx, [text(fd, "propertyId")]);
    await recordPayment(ctx, {
      ...a,
      billId: optional(fd, "folioId"),
      method: (text(fd, "method") || "card") as NewPayment["method"],
      // an earlier day is that day at the place, wherever the server is
      receivedAt:
        day && day < today ? new Date(localToInstant(day, "12:00", zone)).toISOString() : null,
    });
    refresh(fd);
    return { ok: true };
  },
);

export const addChargeAction = withPermission<[FormData], MoneyDone>(
  "charge:create",
  aboutBooking,
  async (ctx, fd) => {
    const a = await typedAmount(ctx, fd);
    if (typeof a === "string") return { ok: false, error: a };
    const off = fd.get("direction") === "off";
    const description = text(fd, "description");
    if (!description) return { ok: false, error: (await words(ctx.locale))("sayWhat") };
    await addCharge(ctx, {
      bookingId: a.bookingId,
      billId: optional(fd, "folioId"),
      kind: off ? "adjustment" : ((text(fd, "kind") || "extra") as NewCharge["kind"]),
      description,
      date: text(fd, "date"),
      amountMinor: off ? -a.amountMinor : a.amountMinor,
    });
    refresh(fd);
    return { ok: true };
  },
);

export const removeChargeAction = withPermission<[FormData], void>(
  "folio:update",
  aboutBooking,
  async (ctx, fd) => {
    await removeCharge(ctx, await assertBookingInProperty(ctx, fd), text(fd, "lineId"));
    refresh(fd);
  },
);

/** Ask for an amount; the answer carries the link, so it can go in any message. */
export const askPaymentAction = withPermission.outside<
  [FormData],
  { id: string; url: string } | string,
  MoneyDone
>(
  "folio:update",
  aboutBooking,
  async (ctx, fd) => {
    const a = await typedAmount(ctx, fd);
    if (typeof a === "string") return a;
    const made = await newRequest(ctx, { ...a, dueOn: text(fd, "date"), note: text(fd, "note") });
    return made === "airbnb" ? (await words(ctx.locale))("refusedTo.airbnb") : made;
  },
  async (made, after, fd) => {
    if (typeof made === "string") return { ok: false, error: made };
    const asked =
      fd.get("write") === "on"
        ? await askForPayment(await engineDeps(), after.orgId, made.id, after.write)
        : null;
    refresh(fd);
    return { ok: true, url: made.url, ...(asked && asked !== "closed" ? { asked } : {}) };
  },
);

/** Ask the guest for an amount that is already planned, today instead of on its day. */
export const askNowAction = withPermission.outside<[FormData], string, MoneyDone>(
  "folio:update",
  aboutBooking,
  async (ctx, fd) =>
    (await plannedOf(ctx, await assertBookingInProperty(ctx, fd), text(fd, "id"))).id,
  async (id, after, fd) => {
    const asked = await askForPayment(await engineDeps(), after.orgId, id, after.write);
    refresh(fd);
    return doneOr(await whyNotAsked(asked, after.locale));
  },
);

export const paymentLinkAction = withPermission<[FormData], { url: string }>(
  "folio:update",
  aboutBooking,
  async (ctx, fd) => ({
    url: await linkTo(ctx, await assertBookingInProperty(ctx, fd), text(fd, "id")),
  }),
);

/** Take an amount from the card the guest left, now. */
export const chargeCardAction = withPermission.outside<[FormData], string, MoneyDone>(
  "payment:capture",
  movesMoney,
  async (ctx, fd) =>
    (await plannedOf(ctx, await assertBookingInProperty(ctx, fd), text(fd, "id"))).id,
  async (id, after, fd) => {
    const r = await chargeKeptCard(await engineDeps(), after.orgId, id, after.write, after.userId);
    refresh(fd);
    return doneOr(await whyNotCharged(r, after.locale));
  },
);

export const dropPaymentAction = withPermission<[FormData], void>(
  "folio:update",
  aboutBooking,
  async (ctx, fd) => {
    const p = await plannedOf(ctx, await assertBookingInProperty(ctx, fd), text(fd, "id"));
    await cancelPayment(await container(), ctx.tx, ctx.orgId, p);
    refresh(fd);
  },
);

export const askWhenDueAction = withPermission<[FormData], void>(
  "folio:update",
  aboutBooking,
  async (ctx, fd) => {
    await askWhenDue(ctx, await assertBookingInProperty(ctx, fd), fd.get("ask") === "on");
    refresh(fd);
  },
);

/**
 * Give money back (PAY-9): to the cards it came from, or written down when somebody hands it over.
 * Without a word about the price only what the guest has paid too much goes back.
 */
export const giveBackAction = withPermission.outside<
  [FormData],
  { bookingId: string; amountMinor: number } | string,
  MoneyDone
>(
  "payment:refund",
  movesMoney,
  async (ctx, fd) => {
    // what comes off the price stands on the guest's bill, and they read why
    if (fd.get("then") === "less" && !text(fd, "reason"))
      return (await words(ctx.locale))("sayWhy");
    return typedAmount(ctx, fd);
  },
  async (a, after, fd) => {
    if (typeof a === "string") return { ok: false, error: a };
    const paymentId = optional(fd, "paymentId");
    const byHand = handedOver(fd);
    const back = await giveBack(
      await engineDeps(),
      after.orgId,
      {
        bookingId: a.bookingId,
        amountMinor: a.amountMinor,
        reason: text(fd, "reason"),
        ...(paymentId ? { paymentId } : {}),
        ...(byHand ? { byHand } : {}),
        notToCards: fd.get("how") === "hand",
        onlyCredit: !fd.has("then"),
        offThePrice: fd.get("then") === "less",
        createdBy: after.userId,
      },
      after.write,
    );
    refresh(fd);
    if (back.refundedMinor + back.refusedMinor > 0) return { ok: true, back };
    return { ok: false, error: (await words(after.locale))("notReturned") };
  },
);

/**
 * Money that did not reach a guest's card: sent once more, handed over by somebody, or looked up at
 * the processor (PAY-9). Not all of it belongs to a booking.
 */
export const seeToMoneyAction = withPermission.outside<
  [FormData],
  Awaited<ReturnType<typeof stuckMoney>>[number] | undefined,
  MoneyDone
>(
  "payment:refund",
  {
    ...movesMoney,
    subject: (fd) =>
      optional(fd, "bookingId")
        ? aboutBooking.subject(fd)
        : { kind: "property", id: text(fd, "propertyId") },
  },
  async (ctx, fd) =>
    (await stuckMoney(ctx, optional(fd, "bookingId"))).find(
      (m) => m.id === text(fd, "id") && m.propertyId === text(fd, "propertyId"),
    ),
  async (m, after, fd) => {
    const step = STUCK_STEPS.find((s) => s === text(fd, "step"));
    const method = handedOver(fd);
    const end: StuckEnd =
      m && step
        ? await seeToMoney(
            await engineDeps(),
            after.orgId,
            m.what,
            { id: m.id, step, ...(method ? { method } : {}) },
            after.write,
          )
        : { state: "closed" };
    refresh(fd);
    revalidatePath("/financials");
    return end.state === "refused"
      ? { ok: false, error: await whyNotSent(end.why, after.locale) }
      : { ok: true, end: end.state };
  },
);

/** The guest's confirmation once more, with a fresh link to their page. */
export const sendConfirmationAction = withPermission<[FormData], void>(
  "message:send",
  aboutBooking,
  async (ctx, fd) => {
    await askConfirmation(
      await container(),
      ctx.tx,
      ctx.orgId,
      await assertBookingInProperty(ctx, fd),
    );
  },
);
