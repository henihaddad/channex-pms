"use server";

import { revalidatePath } from "next/cache";
import { DEPOSIT_DAYS } from "@pms/core";
import {
  agreeWithPlan,
  askDeposit,
  askForDeposit,
  askToPay,
  chargeByHand,
  closeDeposit,
  forgetKeptCard,
  giveBack,
  guestLink,
  recordPayment,
  takeDepositInCash,
  waiveDeposit,
} from "@pms/jobs";
import { withPermission } from "@/server/with-permission";
import {
  amountIn,
  answer,
  answerOutside,
  deskFor,
  moneyOf,
  moneyPage,
  refusedBecause,
  type MoneyAnswer,
  type MoneyPage,
} from "@/server/guest-money";
import { exactMoney } from "@/lib/format";
import { handWay } from "./money-words";

/**
 * What the team does about a guest's money (spec 08 §8.9, 10 §10.4d; persona: whoever is at the
 * desk). Every action answers in a sentence; what a card processor has to do runs after the commit.
 */

const field = (fd: FormData, name: string): string => String(fd.get(name) ?? "").trim();
const page = (bookingId: string): string => `/reservations/${bookingId}`;

/**
 * The property comes from the form, and `deskFor` checks that the booking is in it. Asking a guest
 * for money or writing down what they handed over needs no password; what charges a card or sends
 * money away does (`moves`, spec 02 §2.6).
 */
const onStay = {
  stepUp: false,
  scope: "property" as const,
  resolveScope: (_p: MoneyAnswer, fd: FormData) => ({
    kind: "property" as const,
    id: field(fd, "propertyId"),
  }),
  subject: (_p: MoneyAnswer, fd: FormData) => ({ kind: "booking", id: field(fd, "bookingId") }),
  auditInput: (_p: MoneyAnswer, fd: FormData) =>
    Object.fromEntries([...fd].filter(([k]) => !k.startsWith("$") && !k.endsWith("Id"))),
};

const moves = { ...onStay, stepUp: true };

/** Write to the guest with a link to pay. */
export const askToPayAction = withPermission<[MoneyAnswer, FormData], MoneyAnswer>(
  "payment:capture",
  onStay,
  async (ctx, _prev, fd) => {
    const desk = await deskFor(ctx, fd);
    return answer(desk, async () => {
      const r = await askToPay(desk.deps, ctx.tx, ctx.orgId, desk);
      revalidatePath(page(desk.bookingId));
      return {
        ok: desk.say("asked", { amount: exactMoney(r.amountMinor, r.currency, ctx.locale) }),
      };
    });
  },
);

/** The same link, to send by any other way: a chat, a text message. */
export const payLinkAction = withPermission<[MoneyAnswer, FormData], MoneyAnswer>(
  "payment:capture",
  onStay,
  async (ctx, _prev, fd) => {
    const desk = await deskFor(ctx, fd);
    const money = (await moneyOf(ctx, desk.bookingId))!;
    const link = await guestLink(
      desk.deps,
      ctx.tx,
      ctx.orgId,
      {
        bookingId: desk.bookingId,
        departure: money.stay.departure,
      },
      "pay",
    );
    return { ok: desk.say("linkReady"), link };
  },
);

/** Charge the card the guest let us keep. */
export const chargeCardAction = withPermission<[MoneyAnswer, FormData], MoneyAnswer>(
  "payment:capture",
  moves,
  async (ctx, _prev, fd) => {
    const desk = await deskFor(ctx, fd);
    return answerOutside(desk, async (run) => {
      const r = await chargeByHand(desk.deps, ctx.orgId, desk, run);
      revalidatePath(page(desk.bookingId));
      if (r.state === "paid")
        return {
          ok: desk.say("charged", {
            amount: exactMoney(r.amountMinor, r.currency, ctx.locale),
            card: r.card,
          }),
        };
      if (r.state === "declined")
        return {
          error: desk.say("refused", { card: r.card, reason: refusedBecause(desk, r.reason) }),
        };
      return r.state === "nothing"
        ? { error: desk.say("problem.nothing_due") }
        : { ok: desk.say("noAnswerYet") };
    });
  },
);

/** Forget the kept card, when the guest asks for it. */
export const forgetCardAction = withPermission<[MoneyAnswer, FormData], MoneyAnswer>(
  "payment:capture",
  onStay,
  async (ctx, _prev, fd) => {
    const desk = await deskFor(ctx, fd);
    await forgetKeptCard(desk.deps, ctx.tx, ctx.orgId, desk);
    revalidatePath(page(desk.bookingId));
    return { ok: desk.say("forgotten") };
  },
);

/** Money that came in another way: cash at the desk, a transfer, a card terminal. */
export const recordPaymentAction = withPermission<[MoneyAnswer, FormData], MoneyAnswer>(
  "payment:capture",
  onStay,
  async (ctx, _prev, fd) => {
    const desk = await deskFor(ctx, fd);
    const amountMinor = amountIn(fd, "amount", desk.currency);
    if (amountMinor === null) return { error: desk.say("problem.amount") };
    const { balance } = (await moneyOf(ctx, desk.bookingId))!;
    const open = balance.kind === "due" ? balance.dueMinor : 0;
    const cash = (minor: number) => exactMoney(minor, desk.currency, ctx.locale);
    if (amountMinor > open && fd.get("sure") !== "on")
      return { error: desk.say("tooMuch", { amount: cash(open) }), unsure: true };
    await recordPayment(desk.deps, ctx.tx, ctx.orgId, {
      ...desk,
      method: handWay(field(fd, "method")),
      amountMinor,
      on: isDay(field(fd, "date")) ? field(fd, "date") : null,
      folioId: field(fd, "folioId") || null,
    });
    revalidatePath(page(desk.bookingId));
    return { ok: desk.say("recorded", { amount: cash(amountMinor) }) };
  },
);

/** The pages where money leaves. Reading them is free; the button at their end asks for the password. */
export const loadMoneyOut = withPermission<
  [{ bookingId: string; page: "give-back" | "deposit" }],
  MoneyPage
>("payment:refund", { scope: "organization", audit: false, stepUp: false }, async (ctx, i) =>
  moneyPage(ctx, i.bookingId),
);

/** Give money back: to the card it came from, the rest by hand (spec 08 §8.9). */
export const giveBackAction = withPermission<[MoneyAnswer, FormData], MoneyAnswer>(
  "payment:refund",
  moves,
  async (ctx, _prev, fd) => {
    const desk = await deskFor(ctx, fd);
    const amountMinor = amountIn(fd, "amount", desk.currency);
    if (amountMinor === null) return { error: desk.say("problem.amount") };
    return answerOutside(desk, async (run) => {
      const r = await giveBack(
        desk.deps,
        ctx.orgId,
        {
          ...desk,
          amountMinor,
          reason: field(fd, "reason"),
          lowerPrice: fd.get("price") !== "same",
          how: handWay(field(fd, "how")),
        },
        run,
      );
      revalidatePath(page(desk.bookingId));
      const cash = (minor: number) => exactMoney(minor, desk.currency, ctx.locale);
      const parts = [
        r.toCardMinor > 0 ? desk.say("backToCard", { amount: cash(r.toCardMinor) }) : "",
        r.byHandMinor > 0 ? desk.say("backByHand", { amount: cash(r.byHandMinor) }) : "",
      ].filter(Boolean);
      return r.refusedMinor > 0
        ? { error: [...parts, desk.say("backRefused", { amount: cash(r.refusedMinor) })].join(" ") }
        : { ok: parts.join(" ") };
    });
  },
);

/** The payments of the plan that covers a stay like this one, for a stay that has none. */
export const usePlanAction = withPermission<[MoneyAnswer, FormData], MoneyAnswer>(
  "payment:capture",
  onStay,
  async (ctx, _prev, fd) => {
    const desk = await deskFor(ctx, fd);
    const done = await agreeWithPlan(desk.deps, ctx.tx, ctx.orgId, desk);
    revalidatePath(page(desk.bookingId));
    return done ? { ok: desk.say("planDone") } : { error: desk.say("problem.nothing_due") };
  },
);

// ---- the damage deposit (spec 08 §8.9b) -----------------------------------------------------

/** Ask for one, or change what was asked for as long as the guest has not left it. */
export const askDepositAction = withPermission<[MoneyAnswer, FormData], MoneyAnswer>(
  "payment:capture",
  onStay,
  async (ctx, _prev, fd) => {
    const desk = await deskFor(ctx, fd);
    const amountMinor = amountIn(fd, "amount", desk.currency);
    if (amountMinor === null) return { error: desk.say("problem.amount") };
    const terms = {
      amountMinor,
      opensDaysBefore: Number(field(fd, "opens") || DEPOSIT_DAYS.opensDaysBefore),
      returnDaysAfter: Number(field(fd, "returns") || DEPOSIT_DAYS.returnDaysAfter),
    };
    return answer(desk, async () => {
      await askDeposit(desk.deps, ctx.tx, ctx.orgId, { ...desk, terms });
      revalidatePath(page(desk.bookingId));
      return { ok: desk.say("deposit.asked") };
    });
  },
);

/** Send the guest the link to leave it, now. */
export const depositLinkAction = withPermission<[MoneyAnswer, FormData], MoneyAnswer>(
  "payment:capture",
  onStay,
  async (ctx, _prev, fd) => {
    const desk = await deskFor(ctx, fd);
    return answer(desk, async () => {
      await askForDeposit(desk.deps, ctx.tx, ctx.orgId, desk);
      revalidatePath(page(desk.bookingId));
      return { ok: desk.say("deposit.sent") };
    });
  },
);

/** This guest need not leave one. */
export const waiveDepositAction = withPermission<[MoneyAnswer, FormData], MoneyAnswer>(
  "payment:capture",
  onStay,
  async (ctx, _prev, fd) => {
    const desk = await deskFor(ctx, fd);
    await waiveDeposit(desk.deps, ctx.tx, ctx.orgId, desk);
    revalidatePath(page(desk.bookingId));
    return { ok: desk.say("deposit.waived") };
  },
);

/** They handed it over in cash. */
export const cashDepositAction = withPermission<[MoneyAnswer, FormData], MoneyAnswer>(
  "payment:capture",
  onStay,
  async (ctx, _prev, fd) => {
    const desk = await deskFor(ctx, fd);
    return answer(desk, async () => {
      await takeDepositInCash(desk.deps, ctx.tx, ctx.orgId, desk);
      revalidatePath(page(desk.bookingId));
      return { ok: desk.say("deposit.inCash") };
    });
  },
);

/** Give it back, all of it or less what the damage cost. */
export const settleDepositAction = withPermission<[MoneyAnswer, FormData], MoneyAnswer>(
  "payment:refund",
  moves,
  async (ctx, _prev, fd) => {
    const desk = await deskFor(ctx, fd);
    const keep = fd.get("keep") === "some";
    const damageMinor = keep ? amountIn(fd, "damage", desk.currency) : 0;
    if (damageMinor === null) return { error: desk.say("problem.amount") };
    return answerOutside(desk, async (run) => {
      const reason = field(fd, "reason");
      const r = await closeDeposit(desk.deps, ctx.orgId, { ...desk, damageMinor, reason }, run);
      revalidatePath(page(desk.bookingId));
      if (r.problem)
        return { error: desk.say(`deposit.failed.${r.state === "held" ? "held" : "lapsed"}`) };
      const cash = (minor: number) => exactMoney(minor, desk.currency, ctx.locale);
      return {
        ok: desk.say(r.keptMinor > 0 ? "deposit.settledKept" : "deposit.settledBack", {
          kept: cash(r.keptMinor),
          back: cash(r.backMinor),
        }),
      };
    });
  },
);

const isDay = (text: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(text);
