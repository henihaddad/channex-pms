"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { cardRefusal, localToInstant } from "@pms/core";
import {
  askConfirmation,
  askForPayment,
  cancelPayment,
  chargeKeptCard,
  giveBack,
  settleHeld,
  type AskOutcome,
} from "@pms/jobs";
import { parsePrice } from "@/components/calendar-price";
import { engineDeps } from "@/server/booking-engine";
import {
  addCharge,
  askWhenDue,
  linkTo,
  newRequest,
  plannedOf,
  recordPayment,
  removeCharge,
  type NewCharge,
  type NewPayment,
} from "@/server/booking-money";
import { aboutBooking, assertBookingInProperty, bookingCurrency } from "@/server/booking-scope";
import { container } from "@/server/container";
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
      hold: fd.get("hold") === "on",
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
    return newRequest(ctx, { ...a, dueOn: text(fd, "date"), note: text(fd, "note") });
  },
  async (made, after, fd) => {
    if (typeof made === "string") return { ok: false, error: made };
    const asked =
      fd.get("email") === "on"
        ? await askForPayment(await engineDeps(), after.orgId, made.id, after.write)
        : null;
    refresh(fd);
    return { ok: true, url: made.url, ...(asked && asked !== "closed" ? { asked } : {}) };
  },
);

/** Mail the guest the link to an amount that is already planned, today instead of on its day. */
export const emailPaymentAction = withPermission.outside<[FormData], string, MoneyDone>(
  "folio:update",
  aboutBooking,
  async (ctx, fd) =>
    (await plannedOf(ctx, await assertBookingInProperty(ctx, fd), text(fd, "id"))).id,
  async (id, after, fd) => {
    const asked = await askForPayment(await engineDeps(), after.orgId, id, after.write);
    refresh(fd);
    if (asked === "asked") return { ok: true, asked };
    return { ok: false, error: (await words(after.locale))(`refusedTo.${asked}`) };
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
    if (r.state === "paid") return { ok: true };
    const t = await words(after.locale);
    if (r.state === "declined") {
      const reason = t(`refusal.${cardRefusal(r.reason)}`);
      return { ok: false, error: t("cardRefused", { reason }) };
    }
    if (r.state === "waiting") return { ok: false, error: t("chargeWaiting") };
    return { ok: false, error: t(r.state === "no_card" ? "noCardKept" : "refusedTo.closed") };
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

/** Give money back: to the card it came from, or written down when it is handed over (PAY-9). */
export const giveBackAction = withPermission.outside<
  [FormData],
  { bookingId: string; amountMinor: number } | string,
  MoneyDone
>(
  "payment:refund",
  movesMoney,
  async (ctx, fd) => {
    if (!text(fd, "reason")) return (await words(ctx.locale))("sayWhy");
    return typedAmount(ctx, fd);
  },
  async (a, after, fd) => {
    if (typeof a === "string") return { ok: false, error: a };
    const paymentId = optional(fd, "paymentId");
    const r = await giveBack(
      await engineDeps(),
      after.orgId,
      {
        bookingId: a.bookingId,
        amountMinor: a.amountMinor,
        reason: text(fd, "reason"),
        ...(paymentId ? { paymentId } : {}),
        offThePrice: fd.get("then") !== "owed",
        createdBy: after.userId,
      },
      after.write,
    );
    refresh(fd);
    if (r.refundedMinor > 0) return { ok: true };
    return { ok: false, error: (await words(after.locale))("notReturned") };
  },
);

/** A held deposit is taken, all or a part, or let go. */
export const settleHeldAction = withPermission.outside<
  [FormData],
  { bookingId: string; amountMinor?: number } | string,
  MoneyDone
>(
  "payment:refund",
  movesMoney,
  async (ctx, fd) => {
    if (!text(fd, "reason")) return (await words(ctx.locale))("sayWhy");
    return fd.get("action") === "take"
      ? typedAmount(ctx, fd)
      : { bookingId: await assertBookingInProperty(ctx, fd) };
  },
  async (a, after, fd) => {
    if (typeof a === "string") return { ok: false, error: a };
    const r = await settleHeld(
      await engineDeps(),
      after.orgId,
      {
        ...a,
        paymentId: text(fd, "paymentId"),
        action: fd.get("action") === "take" ? "take" : "let_go",
        reason: text(fd, "reason"),
      },
      after.write,
    );
    refresh(fd);
    return r.ok ? r : { ok: false, error: (await words(after.locale))("notSettled") };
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
