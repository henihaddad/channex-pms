import {
  amountText,
  cardRefusal,
  channelKey,
  checkDeposit,
  depositTurn,
  holdsUntil,
  NEVER_WENT,
  NOBODY_KNOWS,
  refundRefusal,
  settleDeposit,
  takeDeposit,
  timeToLook,
  worthAnotherTry,
  type CardRefusal,
  type DepositHow,
  type DepositState,
  type DepositTerms,
  type PaymentMethod,
} from "@pms/core";
import {
  asSystem,
  awaitedDeposits,
  depositsToSettle,
  DrizzleBillingRepository,
  DrizzleDepositRepository,
  DrizzlePaymentScheduleRepository,
  DrizzleTermsRepository,
  whomToAsk,
  withoutTenant,
  type AwaitedDeposit,
  type Deposit,
  type StayMoney,
  type Tx,
  type WhomToAsk,
} from "@pms/db";
import { askingAt, justCame, whyQuiet, type Asking, type Quiet } from "./asking.js";
import { minutesSince } from "./attempts.js";
import { followPayments } from "./booking-money.js";
import type { TxRunner } from "./channels.js";
import {
  byKeptCard,
  canHold,
  daysOfDeposit,
  depositNow,
  depositToday as todayAt,
  type DepositNow,
} from "./deposit-days.js";
import { eachOfOrgs } from "./each-org.js";
import { moneyLetterFor, sendQuietly, type MoneyLetter } from "./guest-mail.js";
import {
  backKey,
  mayStep,
  sendBack,
  tooLateToRepeat,
  watchMoneyBack,
  type SeeTo,
  type SentBack,
  type StuckEnd,
} from "./money-back.js";
import {
  askGuest,
  payOnPage,
  payPageLink,
  payPlace,
  takeFromCard,
  type AskOutcome,
  type ChargeResult,
  type PayInput,
  type PaymentsDeps,
  type PayPlace,
  type PayResult,
  type ToPay,
} from "./pay.js";

/**
 * Damage deposits (spec 08 §8.9b). A guest leaves one before they arrive, blocked on their card or
 * taken and given back, and it goes back by itself in the evening of its day. Until then somebody
 * here can keep what the damage cost, with a reason the guest reads. It is the guest's money the
 * whole time: only what is kept becomes a payment, and the damage a charge, on the same bill.
 */

const depositsOf = (tx: Tx, orgId: string) => new DrizzleDepositRepository(tx, orgId);

// ---- for the team ---------------------------------------------------------------------------------------------

/**
 * Why nobody can ask for a deposit of this stay. `airbnb`: "Most hosts are not allowed to charge a
 * security deposit", it would cost the listing.
 */
type NoDeposit = "airbnb" | "over";
const noDepositOf = (deps: Pick<PaymentsDeps, "clock">, stay: StayMoney): NoDeposit | null => {
  if (stay.status === "cancelled" || stay.absent || stay.departureDate < todayAt(deps, stay))
    return "over";
  return channelKey(stay.otaName) === "airbnb" ? "airbnb" : null;
};

/** The deposit of a stay as the team sees it: what it is now, and what happens next by itself. */
export interface DepositView extends Omit<Deposit, "how"> {
  /** How the host has it or, before the guest leaves it, how they would today. */
  how: DepositHow;
  opensOn: string;
  open: boolean;
  /** The card they left is blocked, or they are asked for it. Null: nothing happens by itself. */
  next: "card" | "ask" | null;
  /** Why they are not written to, where that is what is missing. */
  quiet: Quiet | "undelivered" | null;
  /** How it would be taken from the card they left if somebody did it now. */
  fromCard: "hold" | "charge";
  /** Why the card they had left was refused. */
  refused: CardRefusal | null;
}

const ENDED: ReadonlySet<DepositState> = new Set(["returned", "kept", "part_kept", "lapsed"]);
const LEFT: ReadonlySet<DepositState> = new Set(["held", "settling", ...ENDED]);

/** The last deposit of a stay, and whether its guest can be asked for one now. */
export async function depositView(
  deps: Pick<PaymentsDeps, "clock" | "payments" | "crypto">,
  tx: Tx,
  orgId: string,
  stay: StayMoney,
): Promise<{
  deposit: DepositView | null;
  mayAsk: boolean;
  /** The payments of the stay that were kept of a deposit. */
  kept: string[];
}> {
  const on = noDepositOf(deps, stay) === null;
  const all = await depositsOf(tx, orgId).list(stay.bookingId);
  const kept = all.flatMap((x) => x.paymentId ?? []);
  const d = all.at(-1);
  if (!d) return { deposit: null, mayAsk: on, kept };
  const asked = d.state === "asked";
  const card = byKeptCard(
    deps.payments,
    d,
    (await new DrizzlePaymentScheduleRepository(tx, orgId).savedCard(d.bookingId)) !== null,
  );
  const plan = daysOfDeposit(deps, d, card);
  const today = todayAt(deps, d);
  const waits = asked && on && today <= d.arrivalDate;
  const whom = waits && !card ? await whomToAsk(tx, { depositId: d.id }) : null;
  const quiet = whom && whyNoLetter(whom, await askingAt(deps, tx, orgId));
  return {
    mayAsk: on && (d.state === "waived" || ENDED.has(d.state)),
    kept,
    deposit: {
      ...d,
      how: d.how ?? plan.how,
      opensOn: plan.opensOn,
      open: plan.open,
      next: waits && card ? "card" : whom && quiet === null && d.asks < 2 ? "ask" : null,
      quiet,
      fromCard: takeDeposit({
        on: today,
        returnOn: d.returnOn,
        canHold: canHold(deps.payments),
        keptCard: true,
      }).how,
      refused: asked && d.lastError !== null ? cardRefusal(d.lastError) : null,
    },
  };
}

/** Why nobody writes to a guest about their deposit by itself; null while somebody does. */
const whyNoLetter = (g: WhomToAsk, asking: Asking): Quiet | "undelivered" | null =>
  whyQuiet(g, asking) ?? (g.undelivered ? "undelivered" : null);

/** Ask this guest for a deposit, or change what was asked for as long as they have not left it. */
export async function askDeposit(
  deps: Pick<PaymentsDeps, "clock">,
  tx: Tx,
  orgId: string,
  r: { bookingId: string; terms: DepositTerms; by: string },
): Promise<{ id: string } | NoDeposit | "left" | "terms"> {
  const { amountMinor, opensDaysBefore, returnDaysAfter } = r.terms;
  const terms: DepositTerms = { amountMinor, opensDaysBefore, returnDaysAfter };
  if (!checkDeposit(terms).ok) return "terms";
  const stay = await new DrizzleTermsRepository(tx, orgId).stay(r.bookingId);
  if (!stay) return "over";
  const no = noDepositOf(deps, stay);
  if (no) return no;
  const repo = depositsOf(tx, orgId);
  const last = (await repo.list(r.bookingId)).at(-1);
  const d = last ? await repo.get(last.id, true) : null;
  if (d?.state === "held" || d?.state === "settling") return "left";
  if (d?.state === "asked" || d?.state === "waived") {
    // the card they left is blocked for what they agreed to, never for more
    const more = amountMinor > d.amountMinor ? { createdBy: r.by } : {};
    // asked for after all, where somebody had decided that it is not needed
    const again = d.state === "waived" ? { state: "asked" as const, settledBy: null } : {};
    await repo.update(d.id, { ...terms, ...more, ...again, settledAt: null });
    return { id: d.id };
  }
  return {
    id: await repo.ask({
      ...terms,
      bookingId: r.bookingId,
      currency: stay.currency,
      createdBy: r.by,
      createdAt: deps.clock.now().toString(),
    }),
  };
}

/** This guest need not leave one. */
export async function waiveDeposit(
  deps: Pick<PaymentsDeps, "clock">,
  tx: Tx,
  orgId: string,
  id: string,
  by: string,
): Promise<boolean> {
  const repo = depositsOf(tx, orgId);
  if ((await repo.get(id, true))?.state !== "asked") return false;
  const settledAt = deps.clock.now().toString();
  await repo.update(id, { state: "waived", settledBy: by, settledAt });
  return true;
}

/** Handed over at the door, sent by transfer or left on the host's own terminal: a person gives it back too. */
export async function depositByHand(
  deps: Pick<PaymentsDeps, "clock">,
  tx: Tx,
  orgId: string,
  id: string,
  method: PaymentMethod,
): Promise<boolean> {
  const repo = depositsOf(tx, orgId);
  if ((await repo.get(id, true))?.state !== "asked") return false;
  const heldAt = deps.clock.now().toString();
  await repo.update(id, { state: "held", how: "hand", method, heldAt, lastError: null });
  return true;
}

/**
 * Nobody knows yet what the damage costs: it goes back on another day than the one that was agreed.
 * `bank`: a block on a card can't be kept any longer than the bank keeps it.
 */
export async function moveReturn(
  deps: Pick<PaymentsDeps, "clock">,
  tx: Tx,
  orgId: string,
  id: string,
  on: string,
): Promise<"ok" | "bank" | "past" | "closed"> {
  const repo = depositsOf(tx, orgId);
  const d = await repo.get(id, true);
  if (d?.state !== "held") return "closed";
  if (on < todayAt(deps, d)) return "past";
  if (d.holdsUntil && on > d.holdsUntil) return "bank";
  await repo.update(id, { returnOn: on });
  return "ok";
}

/** Write to the guest: here is the page where you leave it, or how else to hand it over. */
export const askForDeposit = (
  deps: PaymentsDeps,
  orgId: string,
  id: string,
  run: TxRunner,
  again = false,
): Promise<AskOutcome> =>
  askGuest(
    deps,
    run,
    async (tx) => {
      const d = await depositsOf(tx, orgId).get(id);
      if (d?.state !== "asked" || !d.comes || todayAt(deps, d) > d.departureDate) return "closed";
      const { by, words } = await askingAt(deps, tx, orgId);
      if (by === null) return "no_way";
      const { how } = daysOfDeposit(deps, d, false);
      return depositLetter(deps, tx, orgId, by === "link" ? { ...d, how } : d, {
        template: "deposit_due",
        more: {
          // their bank said no to the card they had left
          ...(d.lastError ? { refused: "1" } : again ? { reminder: "1" } : {}),
          ...(by === "link"
            ? { url: await depositLink(deps, tx, orgId, id) }
            : { howToPay: words! }),
        },
      });
    },
    (tx, at, messageId) => depositsOf(tx, orgId).asked(id, at, messageId),
  );

/** The address of the page where a deposit is left: the same one each time it is asked for. */
export const depositLink = (
  deps: Pick<PaymentsDeps, "crypto" | "appUrl">,
  tx: Tx,
  orgId: string,
  id: string,
): Promise<string> => payPageLink(deps, depositsOf(tx, orgId), id);

export interface DepositPage extends PayPlace, DepositNow {}

/** The page where a guest leaves their deposit, and sees afterwards what has become of it. */
export async function depositPage(
  deps: Pick<PaymentsDeps, "crypto" | "clock" | "payments">,
  tx: Tx,
  orgId: string,
  id: string,
): Promise<DepositPage | null> {
  const d = await depositsOf(tx, orgId).get(id);
  const at = d && (await payPlace(deps, tx, orgId, d.bookingId, { depositId: id }));
  return d && at && { ...at.place, ...depositNow(deps, d) };
}

/** What every letter about a deposit says of it. A word: this guest can't be written to about it. */
async function depositLetter(
  deps: PaymentsDeps,
  tx: Tx,
  orgId: string,
  d: Deposit,
  what: {
    template: "deposit_due" | "deposit_held" | "deposit_settled";
    more?: Record<string, string>;
  },
): Promise<MoneyLetter | "airbnb" | "no_email"> {
  const letter = await moneyLetterFor(deps, tx, orgId, d.bookingId);
  if (typeof letter === "string") return letter;
  const price = (minor: number): string => amountText(minor, d.currency, letter.who.locale);
  const backMinor = d.amountMinor - d.keptMinor;
  return letter.write(what.template, {
    amount: price(d.amountMinor),
    how: d.how ?? "hand",
    returnOn: d.returnOn,
    ...(d.keptMinor > 0
      ? {
          kept: price(d.keptMinor),
          reason: d.reason ?? "",
          ...(backMinor > 0 ? { back: price(backMinor) } : {}),
        }
      : {}),
    ...what.more,
  });
}

/** Nobody waits for the letters that only tell a guest something: one that can't be written is none. */
const ifWritten = (l: MoneyLetter | string): MoneyLetter | null =>
  typeof l === "string" ? null : l;

// ---- leaving it -----------------------------------------------------------------------------------------------

/** The deposit of a stay as something to pay (`pay.ts`): blocked where that lasts, else taken. */
export function depositToLeave(deps: PaymentsDeps, orgId: string, id: string): ToPay {
  return {
    paidFor: { depositId: id },
    async read(tx, { lock, keptCard = false }) {
      const d = await depositsOf(tx, orgId).get(id, lock);
      if (!d) return null;
      const on = todayAt(deps, d);
      const waited = d.state === "asked" && d.comes && on <= d.departureDate;
      // somebody of the team may take it before its days begin; a guest is asked to wait for them
      const open = waited && (keptCard || daysOfDeposit(deps, d, false).open);
      const { how } = takeDeposit({
        on,
        returnOn: d.returnOn,
        canHold: canHold(deps.payments),
        keptCard,
      });
      return {
        state: open ? "open" : LEFT.has(d.state) ? "paid" : "closed",
        bookingId: d.bookingId,
        amountMinor: d.amountMinor,
        currency: d.currency,
        capture: how === "hold" ? "manual" : "automatic",
        name: "Damage deposit",
      };
    },
    async paid(tx, a, intent) {
      const repo = depositsOf(tx, orgId);
      const d = (await repo.get(id))!;
      const at = deps.clock.now().toString();
      const how: DepositHow = intent.status === "requires_capture" ? "hold" : "charge";
      const left = {
        how,
        method: "card" as const,
        // what they agreed to when they left it, also when somebody has asked for less since
        amountMinor: a.amountMinor,
        providerRef: intent.intentId,
        heldAt: at,
        holdsUntil: how === "hold" ? holdsUntil(todayAt(deps, d), a.source !== "guest") : null,
        lastError: null,
      };
      if (d.state === "asked" && d.comes) {
        await repo.update(id, { state: "held", ...left });
        const letter = await depositLetter(
          deps,
          tx,
          orgId,
          { ...d, ...left },
          { template: "deposit_held" },
        );
        return { paymentId: null, letter: ifWritten(letter) };
      }
      // nobody waits for it any more, or it is there already: it goes back, and nobody has to think of it
      const back = { ...left, state: "settling" as const, settledAt: at };
      if (d.state === "asked" || d.state === "waived") await repo.update(id, back);
      else
        await repo.ask(
          {
            amountMinor: d.amountMinor,
            opensDaysBefore: d.opensDaysBefore,
            returnDaysAfter: d.returnDaysAfter,
            bookingId: d.bookingId,
            currency: d.currency,
            createdBy: d.createdBy,
            createdAt: at,
          },
          back,
        );
      return { paymentId: null, letter: null };
    },
    refused: (tx, why) => depositsOf(tx, orgId).update(id, { lastError: why }),
  };
}

/** The guest leaves it on its page. */
export const leaveDeposit = (
  deps: PaymentsDeps,
  orgId: string,
  id: string,
  input: PayInput,
  run: TxRunner,
): Promise<PayResult> => payOnPage(deps, orgId, depositToLeave(deps, orgId, id), input, run);

/** From the card the guest left when they booked, by the job or by one of the team (`by`). */
export const depositFromCard = (
  deps: PaymentsDeps,
  orgId: string,
  id: string,
  run: TxRunner,
  by: string | null = null,
): Promise<ChargeResult> => takeFromCard(deps, orgId, depositToLeave(deps, orgId, id), run, by);

// ---- giving it back, or keeping some ----------------------------------------------------------------------------

export interface DepositOutcome {
  /** `settling`: decided, and the card processor has yet to do its part. */
  state: DepositState;
  keptMinor: number;
  backMinor: number;
  /** What the card processor said, when it did not do what was decided. */
  problem: string | null;
}

const outcomeOf = (d: Deposit): DepositOutcome => ({
  state: d.state,
  keptMinor: d.keptMinor,
  backMinor: d.amountMinor - d.keptMinor,
  problem: d.lastError,
});

/**
 * Settle a deposit once: all of it back, or less what the damage cost. The decision is written down
 * first, then the card processor is asked, then what became of it is written down: a line that
 * breaks in between leaves one that says "settling", and `payments.sweep` finishes it. Null when
 * it is not there to settle any more, or not like this.
 */
export async function closeDeposit(
  deps: PaymentsDeps,
  orgId: string,
  c: { id: string; damageMinor: number; reason: string; by: string | null },
  run: TxRunner,
): Promise<DepositOutcome | null> {
  const decided = await run(async (tx) => {
    const repo = depositsOf(tx, orgId);
    const d = await repo.get(c.id, true);
    const s = d && settleDeposit(d, c.damageMinor, c.reason);
    if (!s?.ok) return null;
    await repo.update(c.id, {
      state: "settling",
      keptMinor: s.value.keptMinor,
      damageMinor: s.value.damageMinor,
      reason: c.reason.trim() || null,
      settledBy: c.by,
      settledAt: deps.clock.now().toString(),
      lastError: null,
    });
    return repo.get(c.id);
  });
  return decided && carryOut(deps, orgId, decided, run);
}

/** Somebody sees to a deposit that would not go back; the job does it as well, once a day. */
export async function seeToDeposit(
  deps: PaymentsDeps,
  orgId: string,
  { id, step }: SeeTo,
  run: TxRunner,
): Promise<StuckEnd> {
  const d = await run(async (tx) => {
    const repo = depositsOf(tx, orgId);
    const was = await repo.get(id, true);
    if (was?.state !== "settling" || !mayStep(step, was.lastError)) return null;
    // a processor remembers its refusals: another moment makes it another request
    if (step === "again")
      await repo.update(id, { settledAt: deps.clock.now().toString(), lastError: null });
    if (step === "notGone") {
      await repo.update(id, { lastError: NEVER_WENT });
      await watchMoneyBack(tx, orgId, deps.clock.now().epochMilliseconds);
    }
    return repo.get(id);
  });
  if (!d) return { state: "closed" };
  if (step === "notGone") return { state: "open" };
  const now = await (step === "again"
    ? carryOut(deps, orgId, d, run)
    : writeEnd(deps, orgId, id, DONE, run));
  if (now.state !== "settling") return { state: "done" };
  return now.problem === null
    ? { state: "way" }
    : { state: "refused", why: refundRefusal(now.problem) };
}

type Answer = NonNullable<SentBack>;
/** Done, and nothing the processor has a name for. */
const DONE: Answer = { done: true, ref: "" };

async function carryOut(
  deps: PaymentsDeps,
  orgId: string,
  d: Deposit,
  run: TxRunner,
): Promise<DepositOutcome> {
  const answer = d.how === "hand" ? DONE : await askProcessor(deps, d);
  // nobody answers: it says "settling", and is asked for again within minutes
  return answer ? writeEnd(deps, orgId, d.id, answer, run) : outcomeOf(d);
}

/** What was decided, as the processor is asked for it: null when nobody knows whether it did it. */
async function askProcessor(deps: PaymentsDeps, d: Deposit): Promise<SentBack> {
  const { payments } = deps;
  const intentRef = d.providerRef ?? "";
  if (d.how === "charge") {
    const amountMinor = d.amountMinor - d.keptMinor;
    const key = backKey("deposit", d.id, d.settledAt ?? d.createdAt);
    return amountMinor === 0 ? DONE : sendBack(deps, { intentRef, amountMinor, key });
  }
  const ask = async (): Promise<Answer> => {
    if (d.keptMinor > 0) {
      const r = await payments.capture(intentRef, d.keptMinor);
      if (r.status === "succeeded") return DONE;
      return { done: false, why: r.failureReason ?? r.status };
    }
    const r = await payments.release?.(intentRef);
    if (r?.released) return DONE;
    // taken by somebody in the processor's own office: it does not come free by itself
    if (r?.reason === "succeeded") return { done: false, why: r.reason };
    // a block nobody can let go of lapses at the bank within the week: nothing was ever taken
    deps.log.warn({ depositId: d.id, why: r?.reason }, "deposit.not_released");
    return DONE;
  };
  try {
    return await ask().catch(() => ask());
  } catch (err) {
    deps.log.warn({ depositId: d.id, err }, "deposit.no_answer");
    return null;
  }
}

/** Write down what became of it, once, and tell the guest. */
async function writeEnd(
  deps: PaymentsDeps,
  orgId: string,
  id: string,
  answer: Answer,
  run: TxRunner,
): Promise<DepositOutcome> {
  const { mail, outcome } = await run((tx) => end(deps, tx, orgId, id, answer));
  await sendQuietly(deps, mail);
  return outcome;
}

async function end(
  deps: PaymentsDeps,
  tx: Tx,
  orgId: string,
  id: string,
  answer: Answer,
): Promise<{ outcome: DepositOutcome; mail: MoneyLetter | null }> {
  const repo = depositsOf(tx, orgId);
  const d = (await repo.get(id, true))!;
  // the sweep, or a second press of the button, was quicker
  if (d.state !== "settling") return { outcome: outcomeOf(d), mail: null };
  const settledAt = deps.clock.now().toString();
  const lapsed = !answer.done && d.how === "hold" && d.keptMinor > 0;
  if (!answer.done && !lapsed) {
    // the money is still here: what was decided stands, and it is tried again tomorrow
    await repo.update(id, { lastError: answer.why.slice(0, 300) });
    await watchMoneyBack(tx, orgId, deps.clock.now().epochMilliseconds);
    return { outcome: outcomeOf((await repo.get(id))!), mail: null };
  }
  const billing = new DrizzleBillingRepository(tx, orgId);
  const by = d.settledBy ?? undefined;
  // what was kept stands on the bill already when the rest went back once, and came back
  const written = d.paymentId !== null;
  if (d.damageMinor > 0 && !written)
    await billing.addLine(
      await billing.ensureFolio(d.bookingId),
      {
        kind: "damage",
        description: d.reason ?? "",
        date: todayAt(deps, d),
        amountMinor: d.damageMinor,
        postingKey: `damage:${id}`,
      },
      by,
    );
  // the bank had let go of it before anything was taken: the damage is on the bill all the same
  const keptMinor = lapsed ? 0 : d.keptMinor;
  const paymentId =
    keptMinor > 0 && !written
      ? await billing.addPayment(
          await billing.ensureFolio(d.bookingId),
          {
            method: d.method ?? "card",
            amountMinor: keptMinor,
            state: "captured",
            reason: d.reason ?? "",
            // so that some of it can still go back later
            ...(d.providerRef ? { providerRef: d.providerRef } : {}),
          },
          by,
        )
      : d.paymentId;
  await repo.update(id, {
    state: lapsed
      ? "lapsed"
      : keptMinor === 0
        ? "returned"
        : keptMinor < d.amountMinor
          ? "part_kept"
          : "kept",
    keptMinor,
    paymentId,
    settledAt,
    lastError: answer.done ? null : answer.why.slice(0, 300),
    refundRef: answer.done ? answer.ref || null : null,
  });
  await followPayments(deps, tx, orgId, d.bookingId);
  await watchMoneyBack(tx, orgId, deps.clock.now().epochMilliseconds);
  const now = (await repo.get(id))!;
  // whoever handed it over was there when they got it back; a hold that lapsed is no news for them
  const silent = lapsed || (d.how === "hand" && keptMinor === 0);
  return {
    outcome: outcomeOf(now),
    mail: silent
      ? null
      : ifWritten(await depositLetter(deps, tx, orgId, now, { template: "deposit_settled" })),
  };
}

// ---- by itself ------------------------------------------------------------------------------------------------------

export interface DepositRun {
  /** Taken from cards that were left, and refused. */
  held: number;
  refused: number;
  /** Guests who got the link to leave it. */
  asked: number;
}

/**
 * payments.collect: every quarter of an hour, block deposits on the cards guests left when they
 * booked, once each, and send everybody else the link: on the first day they can use it, and once
 * more the day before they arrive (`depositTurn`).
 */
export async function collectDeposits(deps: PaymentsDeps): Promise<DepositRun> {
  const now = deps.clock.now().toString();
  const out: DepositRun = { held: 0, refused: 0, asked: 0 };
  const waited = await withoutTenant(deps.db, (tx) => awaitedDeposits(tx, now));
  for (const r of await eachOfOrgs(deps.log, "deposits.collect", waited, (d) =>
    collectOne(deps, d),
  ))
    if (r) out[r]++;
  return out;
}

async function collectOne(deps: PaymentsDeps, d: AwaitedDeposit): Promise<keyof DepositRun | null> {
  const { orgId, id } = d;
  const run: TxRunner = (fn) => asSystem(deps.db, orgId, fn);
  if (justCame(deps, d)) return null;
  if (!d.comes) {
    await run((tx) =>
      depositsOf(tx, orgId).follow(d.bookingId, false, deps.clock.now().toString()),
    );
    return null;
  }
  const card = d.card && deps.payments.chargeSaved !== undefined;
  const plan = daysOfDeposit(deps, d, card);
  const write = whyNoLetter(d, await run((tx) => askingAt(deps, tx, orgId))) === null;
  const turn = depositTurn({ ...d, plan, arrival: d.arrivalDate, card, write });
  if (turn === "card") {
    const r = await depositFromCard(deps, orgId, id, run);
    return r.state === "paid" ? "held" : r.state === "declined" ? "refused" : null;
  }
  if (turn === null) return null;
  return (await askForDeposit(deps, orgId, id, run, turn === "remind")) === "asked"
    ? "asked"
    : null;
}

/**
 * payments.sweep: deposits whose evening has come go back, and what was decided and never answered
 * is asked for again.
 */
export async function settleDeposits(deps: PaymentsDeps): Promise<{ settled: number }> {
  const now = deps.clock.now();
  const minute = Math.floor(now.epochMilliseconds / 60_000) % 60;
  const due = (await withoutTenant(deps.db, (tx) => depositsToSettle(tx, now.toString()))).filter(
    (d) =>
      d.state === "held" ||
      (d.lastError === null
        ? timeToLook(minutesSince(d.settledAt!, deps.clock), minute)
        : worthAnotherTry(d.lastError)),
  );
  const ends = await eachOfOrgs(deps.log, "deposits.settle", due, async ({ orgId, id, ...was }) => {
    const run: TxRunner = (fn) => asSystem(deps.db, orgId, fn);
    if (was.state === "held")
      return closeDeposit(deps, orgId, { id, damageMinor: 0, reason: "", by: null }, run);
    if (was.lastError !== null) return seeToDeposit(deps, orgId, { id, step: "again" }, run);
    const d = await run((tx) => depositsOf(tx, orgId).get(id));
    if (d?.state !== "settling") return null;
    // the processor has forgotten the first request by now: asked again, it might pay twice
    if (d.how === "charge" && tooLateToRepeat(d.settledAt!, deps.clock))
      return writeEnd(deps, orgId, id, { done: false, why: NOBODY_KNOWS }, run);
    return carryOut(deps, orgId, d, run);
  });
  const open: readonly string[] = ["settling", "way", "refused", "closed"];
  return { settled: ends.filter((e) => e && !open.includes(e.state)).length };
}
