"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import {
  askForDeposit,
  closeDeposit,
  depositByHand,
  depositFromCard,
  gaveBackByHand,
  moveReturn,
  settleAgain,
  waiveDeposit,
} from "@pms/jobs";
import { parsePrice } from "@/components/calendar-price";
import { HANDED_OVER } from "@/lib/deposit-words";
import { askThisGuest, depositOf, linkToDeposit, typedDay } from "@/server/booking-deposit";
import { engineDeps } from "@/server/booking-engine";
import { aboutBooking, assertBookingInProperty, bookingCurrency } from "@/server/booking-scope";
import { container } from "@/server/container";
import { whyNotAsked, whyNotCharged } from "@/server/money-words";
import { withPermission } from "@/server/with-permission";
import type { MoneyDone } from "./money.actions";

/**
 * What the team does about a guest's damage deposit (spec 08 §8.9b): ask for it, note that it was
 * handed over, give it back or keep what the damage cost. Asking and writing down move no money, so
 * they are work on the bill; whatever the card processor is asked for wants the password again.
 */
const movesMoney = {
  ...aboutBooking,
  stepUp: true,
  passwordNeeded: { ok: false, error: "", password: true },
} as const;

const text = (fd: FormData, name: string) => String(fd.get(name) ?? "").trim();
const days = (fd: FormData, name: string) => Number(text(fd, name) || Number.NaN);
const refresh = (fd: FormData) => revalidatePath(`/reservations/${text(fd, "bookingId")}`);
const words = (locale: string) => getTranslations({ locale, namespace: "reservations.deposit" });

/** The page shows what is so now; `error` says why it could not be done, null when it was. */
function answer(fd: FormData, error: string | null): MoneyDone {
  refresh(fd);
  return error === null ? { ok: true } : { ok: false, error };
}

/** Why something can't be done about a deposit, as `reservations.deposit.cannot` words it. */
type No = "airbnb" | "over" | "left" | "terms" | "amount" | "reason" | "bank" | "past" | "refused";
const inWords = async (locale: string, no: No | null) =>
  no && (await words(locale))(`cannot.${no}`);

export const askDepositAction = withPermission<[FormData], MoneyDone>(
  "folio:update",
  aboutBooking,
  async (ctx, fd) => {
    const bookingId = await assertBookingInProperty(ctx, fd);
    const currency = await bookingCurrency(ctx, bookingId);
    const r = await askThisGuest(ctx, {
      bookingId,
      amountMinor: parsePrice(text(fd, "amount"), currency) ?? 0,
      opensDaysBefore: days(fd, "opens"),
      returnDaysAfter: days(fd, "returns"),
    });
    return answer(fd, await inWords(ctx.locale, typeof r === "string" ? r : null));
  },
);

/** This guest need not leave one. */
export const waiveDepositAction = withPermission<[FormData], MoneyDone>(
  "folio:update",
  aboutBooking,
  async (ctx, fd) => {
    const { id } = await depositOf(ctx, fd);
    const done = await waiveDeposit(await container(), ctx.tx, ctx.orgId, id, ctx.userId);
    return answer(fd, await inWords(ctx.locale, done ? null : "left"));
  },
);

/** They handed it over: cash, a transfer, the host's own terminal. */
export const depositByHandAction = withPermission<[FormData], MoneyDone>(
  "folio:update",
  aboutBooking,
  async (ctx, fd) => {
    const { id } = await depositOf(ctx, fd);
    const method = HANDED_OVER.find((m) => m === text(fd, "method")) ?? "cash";
    const done = await depositByHand(await container(), ctx.tx, ctx.orgId, id, method);
    return answer(fd, await inWords(ctx.locale, done ? null : "left"));
  },
);

export const depositLinkAction = withPermission<[FormData], { url: string }>(
  "folio:update",
  aboutBooking,
  async (ctx, fd) => ({ url: await linkToDeposit(ctx, (await depositOf(ctx, fd)).id) }),
);

/** Mail the guest the page where they leave it, now. */
export const emailDepositAction = withPermission.outside<
  [FormData],
  { id: string; again: boolean },
  MoneyDone
>(
  "folio:update",
  aboutBooking,
  async (ctx, fd) => {
    const { id, asks } = await depositOf(ctx, fd);
    return { id, again: asks > 0 };
  },
  async ({ id, again }, after, fd) => {
    const asked = await askForDeposit(await engineDeps(), after.orgId, id, after.write, again);
    return answer(fd, await whyNotAsked(asked, after.locale));
  },
);

/** From the card the guest left when they booked, now. */
export const depositFromCardAction = withPermission.outside<[FormData], string, MoneyDone>(
  "payment:capture",
  movesMoney,
  async (ctx, fd) => (await depositOf(ctx, fd)).id,
  async (id, after, fd) => {
    const r = await depositFromCard(await engineDeps(), after.orgId, id, after.write, after.userId);
    return answer(fd, await whyNotCharged(r, after.locale));
  },
);

/** Give all of it back, or keep what the damage cost with the reason the guest reads. */
export const settleDepositAction = withPermission.outside<
  [FormData],
  { id: string; damageMinor: number } | "amount" | "reason",
  MoneyDone
>(
  "payment:refund",
  movesMoney,
  async (ctx, fd) => {
    const { id, currency } = await depositOf(ctx, fd);
    if (text(fd, "keep") !== "some") return { id, damageMinor: 0 };
    const damageMinor = parsePrice(text(fd, "amount"), currency) ?? 0;
    if (damageMinor <= 0) return "amount";
    return text(fd, "reason") ? { id, damageMinor } : "reason";
  },
  async (c, after, fd) => {
    if (typeof c === "string") return answer(fd, await inWords(after.locale, c));
    const by = after.userId;
    const r = await closeDeposit(
      await engineDeps(),
      after.orgId,
      { ...c, reason: text(fd, "reason"), by },
      after.write,
    );
    return answer(fd, await inWords(after.locale, r === null ? "left" : null));
  },
);

/** Nobody knows yet what the damage costs: it waits for another day. */
export const moveReturnAction = withPermission<[FormData], MoneyDone>(
  "folio:update",
  aboutBooking,
  async (ctx, fd) => {
    const { id } = await depositOf(ctx, fd);
    const on = typedDay(text(fd, "until"));
    const r = on ? await moveReturn(await container(), ctx.tx, ctx.orgId, id, on) : "past";
    const no = r === "ok" ? null : r === "closed" ? "left" : r;
    return answer(fd, await inWords(ctx.locale, no));
  },
);

/** The card processor would not give it back: ask once more, or somebody has done it another way. */
export const finishDepositAction = withPermission.outside<[FormData], string, MoneyDone>(
  "payment:refund",
  movesMoney,
  async (ctx, fd) => (await depositOf(ctx, fd)).id,
  async (id, after, fd) => {
    const finish = text(fd, "how") === "again" ? settleAgain : gaveBackByHand;
    const r = await finish(await engineDeps(), after.orgId, id, after.write);
    const no = r === null ? "left" : r.problem ? "refused" : null;
    return answer(fd, await inWords(after.locale, no));
  },
);
