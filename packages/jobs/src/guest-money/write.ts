import {
  channelKey,
  chargeNoticeMessage,
  depositBackMessage,
  depositMessage,
  payNowMessage,
  planDeposit,
  providerCode,
  receiptMessage,
  stayMoney,
  type Id as IdT,
  type PaymentMessageStay,
} from "@pms/core";
import {
  DrizzleMessagingRepository,
  DrizzlePaymentPlanRepository,
  enqueueOutbox,
  type DepositRow,
  type StayFacts,
  type Tx,
} from "@pms/db";
import { paymentsFor } from "../sample/sandbox.js";
import {
  guestContact,
  guestLink,
  GuestMoneyError,
  moneyRepo,
  type GuestMoneyDeps,
  type MoneyActor,
} from "./shared.js";

/**
 * Why nothing here ever writes to this guest about money. Airbnb guests pay Airbnb: a link in a
 * message or a payment outside it can cost the host the listing. And a guest who was forgotten
 * (spec 08 GST-6) has no address and no name any more.
 */
export const neverAsked = (
  stay: Pick<StayFacts, "otaName" | "forgotten">,
): "channel" | "forgotten" | null =>
  stay.forgotten ? "forgotten" : channelKey(stay.otaName) === "airbnb" ? "channel" : null;

export const mayAskForMoney = (stay: Pick<StayFacts, "otaName" | "forgotten">): boolean =>
  neverAsked(stay) === null;

/** Refuses with the reason, `ofAirbnb` when it is the channel that forbids it. */
export function assertMayAsk(
  stay: Pick<StayFacts, "otaName" | "forgotten">,
  ofAirbnb: string,
): void {
  const why = neverAsked(stay);
  if (why === "forgotten") throw new GuestMoneyError("forgotten", "the guest's data was erased");
  if (why) throw new GuestMoneyError("not_allowed", ofAirbnb);
}

/** The payment page has something to offer: a card, or the host's own words on how to pay. */
export const guestsCanPay = async (
  deps: Pick<GuestMoneyDeps, "payments">,
  tx: Tx,
  orgId: string,
): Promise<boolean> =>
  (await paymentsFor(tx, orgId, deps.payments)).kind !== "unconfigured" ||
  (await new DrizzlePaymentPlanRepository(tx, orgId).howToPay()) !== null;

/** What every message about money starts from: the guest, their language and their stay. */
async function greeting(
  deps: GuestMoneyDeps,
  tx: Tx,
  stay: StayFacts,
): Promise<Omit<PaymentMessageStay, "amountMinor" | "link">> {
  const guest = await guestContact(deps, tx, stay.guestId);
  // a channel carries the message itself; ours can only go to an address
  if (providerCode(stay.otaName) === "direct" && !guest.email)
    throw new GuestMoneyError("no_way_to_write", "the guest has no e-mail address");
  return {
    language: guest.language,
    firstName: guest.firstName,
    place: stay.propertyTitle,
    arrivalDate: stay.arrival,
    departureDate: stay.departure,
    currency: stay.currency,
  };
}

/** The same with a link of its own, which leads straight to the payment. */
const letter = async (
  deps: GuestMoneyDeps,
  tx: Tx,
  orgId: string,
  stay: StayFacts,
): Promise<Omit<PaymentMessageStay, "amountMinor">> => ({
  ...(await greeting(deps, tx, stay)),
  link: await guestLink(deps, tx, orgId, stay, "pay"),
});

/** Put a message on the booking's conversation, where staff see it like any other, and send it. */
async function send(
  deps: GuestMoneyDeps,
  tx: Tx,
  orgId: string,
  stay: StayFacts,
  body: string,
  by: MoneyActor,
): Promise<string> {
  const nowIso = deps.clock.now().toString();
  const messaging = new DrizzleMessagingRepository(tx, orgId, deps.crypto);
  const threadId = await messaging.startThread(stay.bookingId, stay.propertyId);
  if (!threadId) throw new GuestMoneyError("not_found", "booking not found");
  const messageId = await messaging.queueGuestMessage(threadId, {
    authorType: by.type === "user" ? "staff" : "automation",
    authorId: by.type === "user" ? by.id : null,
    body,
    sentAt: nowIso,
    ...(by.type === "user" ? {} : { automation: { name: "payments" } as const }),
  });
  await enqueueOutbox(tx, {
    type: "message.deliver",
    orgId: orgId as IdT,
    aggregate: { kind: "message", id: messageId as IdT },
    payload: { messageId },
    occurredAt: nowIso,
    dedupeKey: `message.deliver:${messageId}`,
  });
  return messageId;
}

/**
 * Ask the guest to pay what is due, with a link that leads straight to it (spec 10 §10.4d). The
 * second time it says since when. Used by the job and by the button on the reservation.
 */
export async function askToPay(
  deps: GuestMoneyDeps,
  tx: Tx,
  orgId: string,
  input: { bookingId: string; by: MoneyActor; refusedCard?: string | null },
): Promise<{ messageId: string; amountMinor: number; currency: string }> {
  const nowIso = deps.clock.now().toString();
  const repo = moneyRepo(tx, orgId);
  const stay = await repo.facts(input.bookingId, nowIso);
  if (!stay) throw new GuestMoneyError("not_found", "booking not found");
  assertMayAsk(stay, "Airbnb guests pay through Airbnb");
  const { balance, owed } = stayMoney(stay, stay.today);
  const amountMinor = owed.nowMinor || (balance.kind === "due" ? balance.dueMinor : 0);
  if (amountMinor === 0) throw new GuestMoneyError("nothing_due", "nothing to pay");
  // a link that leads to "you cannot pay here" is worse than no message
  if (!(await guestsCanPay(deps, tx, orgId)))
    throw new GuestMoneyError("no_processor", "no card processor is connected");
  const asked = (await repo.history([stay])).get(stay.bookingId)?.asks ?? 0;
  const body = payNowMessage({
    ...(await letter(deps, tx, orgId, stay)),
    amountMinor,
    since: asked > 0 ? owed.since : null,
    early: owed.nowMinor === 0,
    ...(input.refusedCard ? { refusedCard: input.refusedCard } : {}),
  });
  const messageId = await send(deps, tx, orgId, stay, body, input.by);
  await repo.addRequest({
    bookingId: stay.bookingId,
    kind: "ask",
    amountMinor,
    currency: stay.currency,
    messageId,
    createdBy: input.by.type === "user" ? input.by.id : null,
    createdAt: nowIso,
  });
  return { messageId, amountMinor, currency: stay.currency };
}

/** Say that the kept card will be charged in a few days: how much, when, which card. */
export async function tellOfCharge(
  deps: GuestMoneyDeps,
  tx: Tx,
  orgId: string,
  stay: StayFacts,
  charge: { on: string; amountMinor: number; card: string },
  by: MoneyActor,
): Promise<void> {
  const body = chargeNoticeMessage({ ...(await letter(deps, tx, orgId, stay)), ...charge });
  const messageId = await send(deps, tx, orgId, stay, body, by);
  await moneyRepo(tx, orgId).addRequest({
    bookingId: stay.bookingId,
    kind: "notice",
    amountMinor: charge.amountMinor,
    currency: stay.currency,
    messageId,
    createdBy: null,
    createdAt: deps.clock.now().toString(),
  });
}

/** Their card was charged while they were away. */
export async function thankForCharge(
  deps: GuestMoneyDeps,
  tx: Tx,
  orgId: string,
  bookingId: string,
  charge: { amountMinor: number; card: string },
  by: MoneyActor,
): Promise<void> {
  const stay = await moneyRepo(tx, orgId).facts(bookingId, deps.clock.now().toString());
  if (!stay) return;
  const body = receiptMessage({ ...(await letter(deps, tx, orgId, stay)), ...charge });
  await send(deps, tx, orgId, stay, body, by);
}

/** Ask for the damage deposit once the guest can leave it. */
export async function askForDeposit(
  deps: GuestMoneyDeps,
  tx: Tx,
  orgId: string,
  input: { bookingId: string; by: MoneyActor },
): Promise<string> {
  const nowIso = deps.clock.now().toString();
  const repo = moneyRepo(tx, orgId);
  const stay = await repo.facts(input.bookingId, nowIso);
  const d = await repo.deposit(input.bookingId);
  if (!stay || d?.state !== "asked")
    throw new GuestMoneyError("deposit_state", "no deposit is asked for");
  assertMayAsk(stay, "Airbnb does not allow a deposit outside Airbnb");
  const provider = await paymentsFor(tx, orgId, deps.payments);
  if (provider.kind === "unconfigured")
    throw new GuestMoneyError("no_processor", "no card processor is connected");
  const plan = planDeposit({
    terms: d,
    arrival: stay.arrival,
    departure: stay.departure,
    today: stay.today,
    canHold: Boolean(provider.release),
  });
  if (!plan.open) throw new GuestMoneyError("deposit_early", `opens on ${plan.opensOn}`);
  const body = depositMessage({
    ...(await letter(deps, tx, orgId, stay)),
    amountMinor: d.amountMinor,
    how: plan.how,
    returnDaysAfter: d.returnDaysAfter,
  });
  const messageId = await send(deps, tx, orgId, stay, body, input.by);
  await repo.addRequest({
    bookingId: stay.bookingId,
    kind: "deposit",
    amountMinor: d.amountMinor,
    currency: stay.currency,
    messageId,
    createdBy: input.by.type === "user" ? input.by.id : null,
    createdAt: nowIso,
  });
  return messageId;
}

/** The deposit is back, whole: the guest hears it without having to look. */
export async function tellDepositBack(
  deps: GuestMoneyDeps,
  tx: Tx,
  orgId: string,
  d: Pick<DepositRow, "bookingId" | "amountMinor" | "how">,
  by: MoneyActor,
): Promise<void> {
  if (d.how !== "hold" && d.how !== "charge") return;
  const stay = await moneyRepo(tx, orgId).facts(d.bookingId, deps.clock.now().toString());
  if (!stay || !mayAskForMoney(stay)) return;
  const body = depositBackMessage({
    ...(await greeting(deps, tx, stay)),
    amountMinor: d.amountMinor,
    how: d.how,
  });
  await send(deps, tx, orgId, stay, body, by);
}
