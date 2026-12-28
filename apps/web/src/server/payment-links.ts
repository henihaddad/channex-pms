import { askedNow, dayIn, remindsOn } from "@pms/core";
import {
  DrizzlePaymentRequestRepository,
  DrizzlePaymentRuleRepository,
  rawRows,
  sql,
  type PaymentRequestRow,
  type ScheduledPayment,
} from "@pms/db";
import {
  askForPayment,
  canWriteTo,
  checkAsk,
  guestLanguageOf,
  instalmentsNow,
  linkText,
  noLinkFor,
  PaymentLinkError,
  paymentUrl,
  sendPaymentLink,
  withdrawPaymentLink,
  type AskInput,
  type PaymentLinkDeps,
  type PaymentLinkProblem,
} from "@pms/jobs";
import { engineDeps } from "./booking-engine";
import { notFound } from "./errors";
import { parseAmount } from "./money";
import type { ActorCtx } from "./with-permission";

/** A booking, with the property that the permission was given for. */
export interface StayRef {
  propertyId: string;
  bookingId: string;
}

/** What the reservation says after a link was made, sent or taken back (`?pay=`). */
export const LINK_OUTCOMES = ["sent", "linked", "again", "withdrawn", "paid", "unsent"] as const;
export type LinkOutcome = (typeof LINK_OUTCOMES)[number];

/** A payment that was asked for, or that a payment rule will ask for on its day. */
export interface PaymentRow {
  /** The link's id; an instalment that has no link yet has its own. */
  id: string;
  /** What it is for; null is whatever is open on the bill. */
  what: string | null;
  amountMinor: number;
  /** `settled`: nothing is open any more, so the link asks for nothing. */
  state: "open" | "planned" | "failed" | "paid" | "settled";
  /** Where the guest pays: only of a link that still asks for something. */
  url: string | null;
  /** The day a rule asks for it. */
  dueOn: string | null;
  /** Days on the listing's calendar. */
  sentOn: string | null;
  openedOn: string | null;
  remindedOn: string | null;
  remindsOn: string | null;
  paidOn: string | null;
}

export interface PaymentPanel {
  /** Why no link can ask this guest for money. */
  no: "airbnb" | "no_payments" | null;
  currency: string;
  openMinor: number;
  /** Whether there is a way to write to them. */
  canWrite: boolean;
  /** A card came with the booking: instalments are charged to it. */
  cardOnFile: boolean;
  /** The language the guest is written to in. */
  language: string;
  /** The message that asks for everything that is open; null when nothing is. */
  text: string | null;
  rows: PaymentRow[];
}

export interface Ask {
  /** Everything that is open, or a sum of its own. */
  all: boolean;
  amount: string;
  label: string;
  addToBill: boolean;
  remind: boolean;
  note: string;
}

export type AskAnswer<T = unknown> = ({ ok: true } & T) | { ok: false; code: PaymentLinkProblem };

const PLACE = "…";

/** The booking is of this property: a permission on one listing opens no other. */
async function stayOf(ctx: ActorCtx, i: StayRef) {
  const deps = await engineDeps();
  const repo = new DrizzlePaymentRequestRepository(ctx.tx, ctx.orgId, deps.crypto);
  const stay = await repo.stay(i.bookingId);
  if (stay?.propertyId !== i.propertyId) throw notFound();
  return { deps, repo, stay };
}

/** Everything the money card shows about payments that were asked for, and what a new one says. */
export async function paymentPanel(ctx: ActorCtx, i: StayRef): Promise<PaymentPanel> {
  const { bookingId } = i;
  const { deps, repo, stay } = await stayOf(ctx, i);
  const rules = new DrizzlePaymentRuleRepository(ctx.tx, ctx.orgId);
  const schedule = await rules.listSchedule(bookingId);
  const bill = schedule.length > 0 ? await rules.billOf(bookingId) : null;
  const waiting = bill ? instalmentsNow(deps, schedule, bill) : [];
  const links = await repo.list(bookingId);
  const [card] = await rawRows<{ on_file: boolean }>(
    ctx.tx,
    sql`select exists (select 1 from payment_instrument where booking_id = ${bookingId}
          and provider_token_ref is not null) as on_file`,
  );
  const day = (iso: string | null) => iso && dayIn(iso, stay.timezone);
  const rows: PaymentRow[] = [];
  for (const r of links) {
    if (r.state === "withdrawn") continue;
    // an instalment follows the bill, so its link asks for what the bill makes of it now
    const now = waiting.find((i) => i.id === r.scheduleId)?.amountMinor ?? r.amountMinor;
    const asked = askedNow({ ...r, amountMinor: now }, stay.openMinor);
    const sentOn = day(r.sentAt);
    rows.push({
      id: r.id,
      what: nameOf(r, schedule),
      amountMinor: asked.state === "open" ? asked.amountMinor : (r.paidMinor ?? 0),
      state: asked.state === "withdrawn" ? "settled" : asked.state,
      url: asked.state === "open" ? await paymentUrl(deps, ctx.tx, ctx.orgId, r.id) : null,
      dueOn: null,
      sentOn,
      openedOn: day(r.seenAt),
      remindedOn: day(r.remindedAt),
      remindsOn:
        asked.state === "open" && sentOn
          ? remindsOn(
              { sentOn, remindedOn: day(r.remindedAt), toldOn: day(r.toldAt), remind: r.remind },
              stay.arrival,
            )
          : null,
      paidOn: day(r.paidAt),
    });
  }
  const linked = new Set(links.filter((r) => r.state !== "withdrawn").map((r) => r.scheduleId));
  for (const i of [...waiting, ...schedule.filter((x) => STANDS.has(x.state))])
    if (!linked.has(i.id) && i.amountMinor > 0)
      rows.push({
        id: i.id,
        what: i.name,
        amountMinor: i.amountMinor,
        state: i.state === "scheduled" ? "planned" : i.state === "paid" ? "paid" : "failed",
        url: null,
        dueOn: i.dueOn,
        sentOn: null,
        openedOn: null,
        remindedOn: null,
        remindsOn: null,
        paidOn: null,
      });
  return {
    no: noLinkFor(deps, stay.channel),
    currency: stay.currency,
    openMinor: Math.max(0, stay.openMinor),
    canWrite: canWriteTo(stay),
    cardOnFile: card?.on_file ?? false,
    language: guestLanguageOf(stay.guestLanguage),
    text:
      stay.openMinor > 0
        ? linkText(stay, {
            what: "ask",
            label: null,
            amountMinor: stay.openMinor,
            link: placeOf(deps),
          })
        : null,
    rows: rows.sort((a, b) => ORDER[a.state] - ORDER[b.state]),
  };
}

const STANDS: ReadonlySet<string> = new Set(["failed", "paid"]);
const ORDER = { open: 0, failed: 1, planned: 2, paid: 3, settled: 4 } as const;
const placeOf = (deps: PaymentLinkDeps): string =>
  `${(deps.appUrl ?? "").replace(/\/+$/, "")}/pay/${PLACE}`;
const nameOf = (r: PaymentRequestRow, schedule: readonly ScheduledPayment[]): string | null =>
  r.label ?? schedule.find((i) => i.id === r.scheduleId)?.name ?? null;

/** What somebody typed into the form, in the words the engine knows. */
const wanted = (i: Ask, currency: string) => ({
  kind: i.all ? ("balance" as const) : ("part" as const),
  amountMinor: i.all ? null : parseAmount(i.amount, currency),
  label: i.all ? null : i.label,
  addToBill: !i.all && i.addToBill,
});

/** What the guest would read, or what is wrong with it, while it is still being typed. */
export async function previewAsk(
  ctx: ActorCtx,
  i: StayRef & Ask,
): Promise<AskAnswer<{ text: string }>> {
  const { deps, stay } = await stayOf(ctx, i);
  return answered(async () => {
    const ask = wanted(i, stay.currency);
    checkAsk(deps, stay, ask);
    return {
      text: linkText(stay, {
        what: "ask",
        label: ask.label?.trim() || null,
        amountMinor: ask.amountMinor ?? stay.openMinor,
        link: placeOf(deps),
        note: i.note.trim() || null,
      }),
    };
  });
}

/** Makes a link, and sends it to the guest when asked to. */
export async function makeLink(
  ctx: ActorCtx,
  i: StayRef & Pick<AskInput, "kind" | "amountMinor" | "label" | "addToBill" | "remind">,
  message: { note?: string } | null,
): Promise<{ id: string; url: string; amountMinor: number; currency: string }> {
  const { deps, repo, stay } = await stayOf(ctx, i);
  // looked at before anything is written: a charge must not stay on the bill without its link
  if (message && !canWriteTo(stay))
    throw new PaymentLinkError("no_address", "There is no email address to write to");
  const id = await askForPayment(deps, ctx.tx, ctx.orgId, { ...i, userId: ctx.userId });
  if (message)
    await sendPaymentLink(deps, ctx.tx, ctx.orgId, id, {
      what: "ask",
      note: message.note,
      userId: ctx.userId,
    });
  const asked = askedNow((await repo.get(id))!, (await repo.stay(i.bookingId))!.openMinor);
  return {
    id,
    url: (await paymentUrl(deps, ctx.tx, ctx.orgId, id))!,
    amountMinor: asked.state === "open" ? asked.amountMinor : 0,
    currency: stay.currency,
  };
}

/** The form of the reservation page, which then shows the link. */
export async function askGuest(
  ctx: ActorCtx,
  i: StayRef & Ask & { send: boolean },
): Promise<AskAnswer> {
  const { stay } = await stayOf(ctx, i);
  return answered(async () => {
    const link = await makeLink(
      ctx,
      {
        propertyId: i.propertyId,
        bookingId: i.bookingId,
        ...wanted(i, stay.currency),
        remind: i.remind,
      },
      i.send ? { note: i.note } : null,
    );
    ctx.goTo(placeOnPage(i.bookingId, i.send ? "sent" : "linked", link.id));
    return {};
  });
}

/** The same link once more, in the conversation with the guest. */
export async function sendAgain(ctx: ActorCtx, i: StayRef, linkId: string): Promise<void> {
  const { bookingId } = i;
  const { deps, r } = await linkOf(ctx, i, linkId);
  const sent = await sendPaymentLink(deps, ctx.tx, ctx.orgId, r.id, {
    what: r.sentAt ? "remind" : "ask",
    userId: ctx.userId,
  });
  ctx.goTo(placeOnPage(bookingId, sent ? (r.sentAt ? "again" : "sent") : "unsent", r.id));
}

export async function takeBack(ctx: ActorCtx, i: StayRef, linkId: string): Promise<void> {
  const { bookingId } = i;
  const { deps, r } = await linkOf(ctx, i, linkId);
  try {
    await withdrawPaymentLink(deps, ctx.tx, ctx.orgId, r.id);
    ctx.goTo(placeOnPage(bookingId, "withdrawn"));
  } catch (e) {
    if (!(e instanceof PaymentLinkError)) throw e;
    ctx.goTo(placeOnPage(bookingId, "paid"));
  }
}

/** A link is named by the form, so it has to be one of this very booking. */
async function linkOf(
  ctx: ActorCtx,
  i: StayRef,
  linkId: string,
): Promise<{ deps: PaymentLinkDeps; r: PaymentRequestRow }> {
  if (!/^[0-9a-f-]{36}$/i.test(linkId)) throw notFound();
  const { deps, repo } = await stayOf(ctx, i);
  const r = await repo.get(linkId);
  if (r?.bookingId !== i.bookingId) throw notFound();
  return { deps, r };
}

const placeOnPage = (bookingId: string, outcome: LinkOutcome, linkId?: string): string =>
  `/reservations/${bookingId}?pay=${outcome}${linkId ? `&link=${linkId}` : ""}#payment-links`;

async function answered<T extends object>(run: () => Promise<T>): Promise<AskAnswer<T>> {
  try {
    return { ok: true, ...(await run()) };
  } catch (e) {
    if (e instanceof PaymentLinkError) return { ok: false, code: e.code };
    throw e;
  }
}
