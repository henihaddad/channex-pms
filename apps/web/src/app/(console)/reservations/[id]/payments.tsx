"use client";

import { useOptimistic, useState, useTransition } from "react";
import { useLocale, useTranslations } from "next-intl";
import { mayHaveGone, parseAmount, planRefund, type MoneyMove, type MoneyReason } from "@pms/core";
import { priceInput } from "@/components/calendar-price";
import { SeeToIt } from "@/components/money-back";
import {
  Alert,
  Button,
  Checkbox,
  Choices,
  DateInput,
  Description,
  Dialog,
  Segmented,
  Select,
  Switch,
  cn,
} from "@/components/ui";
import { HANDED_OVER } from "@/lib/deposit-words";
import { dateThere, day, dayMonth, moment } from "@/lib/format";
import { whyNotBack } from "@/lib/refund-words";
import { nextWords } from "@/lib/turn-words";
import type { BookingMoney, Stuck } from "@/server/booking-money";
import {
  addChargeAction,
  askPaymentAction,
  askNowAction,
  askWhenDueAction,
  chargeCardAction,
  dropPaymentAction,
  giveBackAction,
  paymentLinkAction,
  recordPaymentAction,
} from "../money.actions";
import {
  Actions,
  AmountField,
  canWrite,
  HandedOver,
  Line,
  LinkBox,
  MoneyForm,
  Row,
  useMoneyHands,
  type MoneyHands,
} from "./money-parts";
import { Kbd } from "./panels";

/**
 * The payments of one reservation (spec 08 §8.2): what came in, what went back and what is still
 * to come, one list in the order it happens, with what can be done about each next to it. Every
 * dialog keeps what was typed when something is wrong with it.
 */
export interface PaymentsProps {
  bookingId: string;
  propertyId: string;
  /** How the guest is called. */
  guest: string;
  /** Where they booked, as people call it. */
  channel: string;
  /** The stay is still ahead or going on, so what is open can be paid at the property. */
  ahead: boolean;
  /** The payments of its plan in words, by their id: "the rest 30 days before arrival". */
  parts: Readonly<Record<string, string>>;
  /** Who collects a channel's booking, in words; nothing for one sold here. */
  collects: { by: "ota" | "property" | "unknown"; text: string } | null;
  live: boolean;
  money: Pick<
    BookingMoney,
    | "currency"
    | "today"
    | "timezone"
    | "costMinor"
    | "balance"
    | "moves"
    | "next"
    | "stuck"
    | "unplannedMinor"
    | "card"
    | "underWay"
    | "online"
    | "asks"
    | "reach"
    | "whenDue"
    | "bills"
    | "can"
  >;
}

type Received = Extract<MoneyMove, { kind: "received" }>;
type Returned = Extract<MoneyMove, { kind: "returned" }>;
type Planned = Extract<MoneyMove, { kind: "planned" }>;
type Open =
  | { do: "record" }
  | { do: "ask" }
  | { do: "charge" }
  // one payment, or all of them where the guest has paid too much
  | { do: "back"; payment: Received | null; minor: number }
  | { do: "card"; payment: Planned }
  | { do: "link"; url: string; asked?: string }
  | null;

export function Payments(p: PaymentsProps) {
  const t = useTranslations("reservations");
  const say = useTranslations("whoseTurn");
  const [open, setOpen] = useState<Open>(null);
  const { money: m } = p;
  const hands = useMoneyHands({ ...p, currency: m.currency });
  const { amount, form, pending, start, failed } = hands;

  const credit = m.balance.kind === "credit" ? m.balance.creditMinor : 0;
  const giveable = refundable(m.moves);
  const refunds = m.stuck.filter((s) => s.what === "refund");
  // what is stuck on its way back is seen to where it stands in the list
  const toGive = credit - refunds.reduce((sum, s) => sum + s.amountMinor, 0);
  const unused = m.stuck.filter((s) => s.what === "payment");
  const due = m.balance.kind === "due" ? m.balance.dueMinor : 0;

  return (
    <section aria-label={t("pay.title")} className="flex flex-col gap-3" data-testid="payments">
      <div>
        <h3 className="text-sm font-bold">{t("pay.title")}</h3>
        {p.collects ? (
          <p
            className="text-[13px] text-muted"
            data-testid="payment-collect"
            data-collect={p.collects.by}
          >
            {p.collects.text}
          </p>
        ) : null}
      </div>
      {credit > 0 ? (
        <Alert tone="warning" live={false} data-testid="guest-credit">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <p>
              {t("pay.tooMuch", { name: p.guest, amount: amount(credit) })}
              {!p.live && refunds.length === 0 && giveable.some((x) => x.byProcessor)
                ? ` ${t("pay.onItsWay")}`
                : ""}
            </p>
            {m.can.giveBack && toGive > 0 && giveable.length > 0 ? (
              <Button
                size="sm"
                variant="secondary"
                data-testid="give-credit-back"
                onClick={() => setOpen({ do: "back", payment: null, minor: toGive })}
              >
                {t("pay.giveAmountBack", { amount: amount(toGive) })}
              </Button>
            ) : null}
          </div>
        </Alert>
      ) : null}

      {m.moves.length + unused.length + (m.unplannedMinor > 0 ? 1 : 0) === 0 ? (
        p.collects?.by === "ota" ? null : (
          <p className="text-sm text-muted">{t("pay.nothing")}</p>
        )
      ) : (
        <ul className="flex flex-col divide-y divide-border/70 border-y border-border/70">
          {m.moves.map((x) => (
            <li key={x.id} data-move={x.kind} className="flex flex-col gap-2 py-3 text-sm">
              <Move move={x} {...p} amount={amount} />
              <NotBack m={refunds.find((s) => s.id === x.id)} can={m.can.giveBack} hands={hands} />
              {x.kind === "received" && x.leftMinor > 0 && m.can.giveBack ? (
                <Actions>
                  <Button
                    size="sm"
                    variant="ghost"
                    data-testid="give-back"
                    aria-label={t("pay.giveBackOf", { amount: amount(x.amountMinor) })}
                    onClick={() =>
                      setOpen({
                        do: "back",
                        payment: x,
                        minor: toGive > 0 ? Math.min(toGive, x.leftMinor) : x.leftMinor,
                      })
                    }
                  >
                    {t("pay.giveBack")}
                  </Button>
                </Actions>
              ) : null}
              {x.kind === "planned" && m.can.bill ? (
                <Actions>
                  {m.asks && canWrite(m.reach) ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={pending}
                      data-testid="write-guest"
                      onClick={() =>
                        hands.press(
                          () => askNowAction(form({ id: x.id })),
                          t("pay.sentTo", { name: p.guest }),
                        )
                      }
                    >
                      {x.asks > 0 ? t("pay.writeAgain") : t("pay.write")}
                    </Button>
                  ) : null}
                  {m.online && m.card && m.can.take ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => setOpen({ do: "card", payment: x })}
                    >
                      {t("pay.chargeCard")}
                    </Button>
                  ) : null}
                  {m.asks ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={pending}
                      data-testid="copy-link"
                      onClick={() =>
                        hands.copy(
                          () => paymentLinkAction(form({ id: x.id })),
                          (url) => setOpen({ do: "link", url }),
                        )
                      }
                    >
                      {t("pay.copyLink")}
                    </Button>
                  ) : null}
                  {x.reason.request ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={pending}
                      data-testid="drop-payment"
                      onClick={() =>
                        start(() => dropPaymentAction(form({ id: x.id })).catch(failed))
                      }
                    >
                      {t("pay.drop")}
                    </Button>
                  ) : null}
                </Actions>
              ) : null}
            </li>
          ))}
          {unused.map((s) => (
            <li key={s.id} data-move="unused" className="flex flex-col gap-2 py-3 text-sm">
              <Row
                dot="late"
                title={t("refund.unused")}
                sub={<WhyNot why={s.why} again={s.again} stuck />}
                amount={amount(s.amountMinor)}
              />
              <NotBack m={s} can={m.can.giveBack} hands={hands} />
            </li>
          ))}
          {m.unplannedMinor > 0 ? (
            <li data-move="unplanned" className="py-3 text-sm">
              <Row
                dot="open"
                title={p.ahead ? t("pay.atProperty") : t("pay.stillOpen")}
                sub={m.reach === "airbnb" ? say("why.airbnb") : t("pay.notAsked")}
                amount={amount(m.unplannedMinor)}
              />
            </li>
          ) : null}
        </ul>
      )}

      {m.whenDue && canWrite(m.reach) && m.can.bill ? (
        <AskWhenDue
          {...m.whenDue}
          where={t(`pay.where.${m.reach}`, { channel: p.channel })}
          name={p.guest}
          form={form}
          onFail={failed}
        />
      ) : null}

      <div className="flex flex-wrap gap-2">
        {m.can.bill ? (
          <Button
            size="sm"
            variant={due > 0 ? "primary" : "secondary"}
            data-testid="record-payment"
            data-hotkey="$"
            onClick={() => setOpen({ do: "record" })}
          >
            {t("pay.record")}
            <Kbd>$</Kbd>
          </Button>
        ) : null}
        {m.can.bill && m.asks && p.live ? (
          <Button
            size="sm"
            variant="secondary"
            data-testid="ask-payment"
            onClick={() => setOpen({ do: "ask" })}
          >
            {t("pay.ask")}
          </Button>
        ) : null}
        {m.can.charge ? (
          <Button
            size="sm"
            variant="secondary"
            data-testid="add-charge"
            onClick={() => setOpen({ do: "charge" })}
          >
            {t("pay.charge")}
          </Button>
        ) : null}
      </div>

      <MoneyDialog
        {...p}
        open={open}
        due={due}
        credit={credit}
        currency={m.currency}
        amount={amount}
        form={form}
        withPassword={hands.withPassword}
        onClose={() => setOpen(null)}
        onDone={(text, error = false) => {
          setOpen(null);
          hands.show({ text, error });
        }}
        onLink={(url, asked) => setOpen({ do: "link", url, ...(asked ? { asked } : {}) })}
      />
      {hands.around}
    </section>
  );
}

/** What can go back without naming one payment: a channel's own money was never here. */
const refundable = (moves: readonly MoneyMove[]): Received[] =>
  moves.filter(
    (x): x is Received => x.kind === "received" && x.leftMinor > 0 && x.method !== "ota_collected",
  );

/** The two buttons beside money that is stuck, for whoever may give money back. */
const NotBack = ({
  m,
  can,
  hands,
}: {
  m: Stuck | undefined;
  can: boolean;
  hands: ReturnType<typeof useMoneyHands>;
}) => (m && can ? <SeeToIt m={m} hands={hands} /> : null);

function WhyNot({ why, again, stuck }: Pick<Stuck, "why" | "again"> & { stuck: boolean }) {
  const say = useTranslations("alertsPage.text.refund_refused");
  return (
    <span className={cn("block", stuck && "font-semibold text-danger")}>
      {whyNotBack(say, why, again)}
    </span>
  );
}

/** A refund: there, on its way, or one that did not go and what the processor said. */
function GivenBack({
  move: x,
  on,
  stuck,
  amount,
}: {
  move: Returned;
  on: string;
  stuck: Stuck | undefined;
  amount: string;
}) {
  const t = useTranslations("reservations");
  const list = (...parts: Array<string | null>) => parts.filter(Boolean).join(" · ");
  if (x.state === "way")
    return (
      <Row
        dot="held"
        title={t("refund.way")}
        sub={
          <>
            {list(on, x.why)}
            <span className="block">{t("refund.wayHint")}</span>
          </>
        }
        amount={amount}
        struck
      />
    );
  if (x.refused)
    return (
      <Row
        dot={stuck ? "late" : "back"}
        title={t(mayHaveGone(x.refused) ? "refund.unsure" : "refund.notBack")}
        sub={
          <>
            {list(on, x.why)}
            <WhyNot why={x.refused} again={stuck?.again ?? false} stuck={stuck !== undefined} />
          </>
        }
        amount={amount}
        struck
      />
    );
  const how = x.byProcessor ? t("pay.toCard") : t(`folio.methods.${x.method}`);
  return (
    <Row dot="back" title={t("pay.given")} sub={list(on, how, x.why)} amount={amount} struck />
  );
}

function Move({
  move: x,
  guest,
  parts,
  money: m,
  amount,
}: PaymentsProps & { move: MoneyMove; amount: (minor: number) => string }) {
  const t = useTranslations("reservations");
  const locale = useLocale();
  const on = (iso: string) => dayMonth(dateThere(iso, m.timezone), locale);
  const list = (...parts: Array<string | null>) => parts.filter(Boolean).join(" · ");
  if (x.kind === "returned")
    return (
      <GivenBack
        move={x}
        on={on(x.at)}
        stuck={m.stuck.find((s) => s.id === x.id)}
        amount={amount(-x.amountMinor)}
      />
    );
  const planned = (r: MoneyReason) => {
    const words = r.ruleId ? parts[r.ruleId] : undefined;
    return words ? words.charAt(0).toLocaleUpperCase(locale) + words.slice(1) : r.name;
  };
  const why = x.reason
    ? (x.reason.note ?? (x.reason.request ? t("pay.requested") : planned(x.reason)))
    : null;
  if (x.kind === "received") {
    const back = x.amountMinor - x.leftMinor;
    const method = t(`folio.methods.${x.method}`);
    const kept = x.damage !== null;
    return (
      <Row
        dot="in"
        title={kept ? t("deposit.keptOfIt") : (why ?? method)}
        sub={list(
          on(x.at),
          kept ? x.damage : why ? method : null,
          back > 0 ? t("pay.partBack", { amount: amount(back) }) : null,
        )}
        amount={amount(x.amountMinor)}
      />
    );
  }
  const done = list(
    x.refused ? t("pay.refused", { reason: t(`pay.refusal.${x.refused}`) }) : null,
    x.asks > 0
      ? t("pay.askedOn", {
          n: x.asks,
          date: x.askedAt ? on(x.askedAt) : dayMonth(x.dueOn, locale),
        })
      : null,
  );
  return (
    <Row
      dot={x.overdue || x.refused ? "late" : "open"}
      title={why}
      sub={
        <>
          <span className={cn(x.overdue && "font-semibold text-danger")}>
            {x.overdue
              ? t("pay.wasDue", { date: day(x.dueOn, locale) })
              : x.dueOn === m.today
                ? t("pay.dueToday")
                : t("pay.due", { date: day(x.dueOn, locale) })}
          </span>
          {done ? ` · ${done}` : ""}
          <Next move={x} guest={guest} money={m} />
        </>
      }
      amount={amount(x.amountMinor)}
    />
  );
}

/** What happens next with an amount that is still to come, or that it is our turn, and why. */
function Next({
  move: x,
  guest,
  money: m,
}: Pick<PaymentsProps, "guest" | "money"> & { move: Planned }) {
  const t = useTranslations("reservations.pay");
  const say = useTranslations("whoseTurn");
  const locale = useLocale();
  const since = m.underWay[x.id];
  const step = m.next[x.id];
  if (since)
    return (
      <span className="block">{t("underWay", { when: moment(since, locale, m.timezone) })}</span>
    );
  if (!step) return null;
  const { ours, text } = nextWords(
    say,
    { ...x, ...step },
    { name: guest, card: m.card?.name ?? t("cardOnFile"), today: m.today, locale },
  );
  return (
    <span
      className={cn("block", ours && "font-semibold text-warning")}
      data-testid="next-step"
      data-turn={ours ? "yours" : "itself"}
    >
      {text}
    </span>
  );
}

/** Whether the guest is written to on the day an amount is due: saved as it is pressed. */
function AskWhenDue({
  on: ask,
  agreed,
  where,
  name,
  form,
  onFail,
}: {
  on: boolean;
  agreed: boolean;
  where: string;
  name: string;
  form: (extra: Record<string, string>) => FormData;
  onFail: () => void;
}) {
  const t = useTranslations("reservations.pay");
  const [on, setOn] = useOptimistic(ask);
  const [, start] = useTransition();
  return (
    <Switch
      checked={on}
      testId="ask-when-due"
      onChange={(next) =>
        start(async () => {
          setOn(next);
          await askWhenDueAction(form({ ask: next ? "on" : "off" })).catch(onFail);
        })
      }
      description={[t("askWhenDueHint", { where }), agreed ? null : t("notAgreed")]
        .filter(Boolean)
        .join(" ")}
    >
      {t("askWhenDue", { name })}
    </Switch>
  );
}

// ---- the dialogs --------------------------------------------------------------------------------------

type DialogProps = PaymentsProps &
  MoneyHands & {
    open: Open;
    due: number;
    credit: number;
    amount: (minor: number) => string;
    onDone: (text: string, error?: boolean) => void;
    onLink: (url: string, asked?: string) => void;
  };

function MoneyDialog(p: DialogProps) {
  const t = useTranslations("reservations.pay");
  const { open } = p;
  const title = !open
    ? ""
    : open.do === "record"
      ? t("record")
      : open.do === "ask"
        ? t("askTitle", { name: p.guest })
        : open.do === "charge"
          ? t("chargeTitle")
          : open.do === "back"
            ? t("backTitle")
            : open.do === "card"
              ? t("cardTitle", {
                  amount: p.amount(open.payment.amountMinor),
                  card: p.money.card?.name ?? t("cardOnFile"),
                })
              : t("linkTitle");
  const description = !open
    ? null
    : open.do === "card"
      ? t("cardHint", { name: p.guest })
      : open.do === "link"
        ? open.asked === "asked"
          ? t("linkSent", { name: p.guest })
          : open.asked
            ? t(`refusedTo.${open.asked}`)
            : t("linkHint")
        : null;
  return (
    <Dialog
      open={open !== null}
      onClose={p.onClose}
      title={title}
      description={description}
      testId="money-dialog"
    >
      {open?.do === "record" ? <RecordForm {...p} /> : null}
      {open?.do === "ask" ? <AskForm {...p} /> : null}
      {open?.do === "charge" ? <ChargeForm {...p} /> : null}
      {open?.do === "back" ? <BackForm {...p} payment={open.payment} minor={open.minor} /> : null}
      {open?.do === "card" ? <CardForm {...p} payment={open.payment} /> : null}
      {open?.do === "link" ? <LinkBox url={open.url} onClose={p.onClose} /> : null}
    </Dialog>
  );
}

/** Which bill, only for a booking split between several. */
function BillField({ bills }: { bills: BookingMoney["bills"] }) {
  const t = useTranslations("reservations.pay");
  if (bills.length < 2) return null;
  return (
    <Select name="folioId" label={t("whichBill")} defaultValue={bills[0]!.id}>
      {bills.map((b) => (
        <option key={b.id} value={b.id}>
          {b.label === "Main" ? t("mainBill") : b.label}
        </option>
      ))}
    </Select>
  );
}

function RecordForm(p: DialogProps) {
  const t = useTranslations("reservations");
  // what the plan asks for next is the likeliest thing to have been paid; the rest is a press away
  const plan = p.money.moves.filter((x): x is Planned => x.kind === "planned");
  const byToday = plan
    .filter((x) => x.dueOn <= p.money.today)
    .reduce((sum, x) => sum + x.amountMinor, 0);
  const next = Math.min(byToday || plan[0]?.amountMinor || p.due, p.due);
  return (
    <MoneyForm
      p={p}
      action={recordPaymentAction}
      submit={t("pay.recordSave")}
      onOk={() => p.onDone(t("pay.recorded"))}
    >
      <div className="flex flex-wrap gap-4">
        <AmountField
          p={p}
          minor={next}
          others={
            next < p.due
              ? [
                  { label: t("pay.nextIs", { amount: p.amount(next) }), minor: next },
                  { label: t("pay.allOfIt", { amount: p.amount(p.due) }), minor: p.due },
                ]
              : []
          }
        />
        <DateInput
          name="date"
          label={t("pay.cameOn")}
          defaultValue={p.money.today}
          max={p.money.today}
          className="w-44"
        />
      </div>
      <Select name="method" label={t("folio.method")} defaultValue="card">
        {(["card", "cash", "bank_transfer", "ota_collected", "virtual_card"] as const).map((x) => (
          <option key={x} value={x}>
            {x === "card" ? t("pay.cardByHand") : t(`folio.methods.${x}`)}
          </option>
        ))}
      </Select>
      <BillField bills={p.money.bills} />
    </MoneyForm>
  );
}

function AskForm(p: DialogProps) {
  const t = useTranslations("reservations.pay");
  return (
    <MoneyForm
      p={p}
      action={askPaymentAction}
      submit={t("askSave")}
      onOk={(r) => (r.url ? p.onLink(r.url, r.asked) : p.onDone(t("recorded")))}
    >
      <div className="flex flex-wrap gap-4">
        <AmountField p={p} minor={p.money.unplannedMinor || p.due} />
        <DateInput
          name="date"
          label={t("payBy")}
          defaultValue={p.money.today}
          min={p.money.today}
          className="w-44"
        />
      </div>
      <Line name="note" label={t("whatFor")} hint={t("whatForHint", { name: p.guest })} />
      {canWrite(p.money.reach) ? (
        <Checkbox
          name="write"
          defaultChecked
          testId="ask-write"
          description={t(`where.${p.money.reach}`, { channel: p.channel })}
        >
          {t("writeNow", { name: p.guest })}
        </Checkbox>
      ) : (
        <Description>{t("noEmailYet", { name: p.guest })}</Description>
      )}
    </MoneyForm>
  );
}

function ChargeForm(p: DialogProps) {
  const t = useTranslations("reservations");
  const [direction, setDirection] = useState<"on" | "off">("on");
  return (
    <MoneyForm
      p={p}
      action={addChargeAction}
      extra={{ direction }}
      submit={direction === "on" ? t("pay.chargeSave") : t("pay.takeOffSave")}
      onOk={() => p.onDone(t("pay.charged"))}
    >
      <Segmented
        label={t("pay.direction")}
        value={direction}
        onChange={setDirection}
        options={[
          { value: "on", label: t("pay.addTo") },
          { value: "off", label: t("pay.takeOff") },
        ]}
        className="self-start"
      />
      {direction === "on" ? (
        <Select name="kind" label={t("folio.kind")} defaultValue="extra">
          {(["extra", "damage", "cleaning_fee", "tourist_tax"] as const).map((k) => (
            <option key={k} value={k}>
              {t(`folio.kinds.${k}`)}
            </option>
          ))}
        </Select>
      ) : null}
      <Line name="description" label={t("pay.wording")} hint={t("pay.wordingHint")} required />
      <div className="flex flex-wrap gap-4">
        <AmountField p={p} minor={0} />
        <DateInput
          name="date"
          label={t("folio.date")}
          defaultValue={p.money.today}
          className="w-44"
        />
      </div>
      <BillField bills={p.money.bills} />
    </MoneyForm>
  );
}

/**
 * Money back, of one payment or of all (spec 08 §8.9, BILL-4 and BILL-5): how much, which way, and
 * what it does to the price. What will happen is said in full before the button is pressed.
 */
function BackForm(p: DialogProps & { payment: Received | null; minor: number }) {
  const t = useTranslations("reservations.refund");
  const tp = useTranslations("reservations.pay");
  const say = useTranslations("alertsPage.text.refund_refused");
  const locale = useLocale();
  const { money: m, payment, credit, currency } = p;
  const [typed, setTyped] = useState(priceInput(p.minor, currency, locale));
  const [how, setHow] = useState<"card" | "hand">("card");
  const [then, setThen] = useState<"less" | "owed">("less");
  const from = payment ? [payment] : refundable(m.moves);
  const left = from.reduce((sum, x) => sum + x.leftMinor, 0);
  const minor = Math.min(parseAmount(typed, currency) ?? 0, left);
  // only the processor that took a payment can send it back to its card
  const byCard = m.online && from.some((x) => x.byProcessor);
  const { parts } = planRefund(
    from.map((x) => ({
      id: x.id,
      leftMinor: x.leftMinor,
      byCard: byCard && how === "card" && x.byProcessor,
      forDamage: x.damage !== null,
      receivedAt: x.at,
    })),
    minor,
  );
  const cards = parts.filter((x) => x.byCard);
  const toCard = cards.reduce((sum, x) => sum + x.amountMinor, 0);
  const byHand = parts.find((x) => !x.byCard);
  const paidBy = from.find((x) => x.id === byHand?.paymentId);
  // what the guest had paid too much goes back without touching the price
  const beyond = Math.max(0, minor - credit);
  const less = beyond > 0 && then === "less";
  const effects = [
    ...(toCard > 0 && parts.length > 1
      ? [t("effect.card", { amount: p.amount(toCard), count: cards.length })]
      : []),
    ...(toCard > 0 && byHand ? [t("effect.hand", { amount: p.amount(minor - toCard) })] : []),
    ...(less
      ? [
          t("effect.less", {
            now: p.amount(m.costMinor - beyond),
            before: p.amount(m.costMinor),
          }),
        ]
      : []),
  ];
  const amounts = [
    { label: t("tooMuch", { amount: p.amount(credit) }), minor: credit },
    { label: t("all", { amount: p.amount(left) }), minor: left },
  ].filter((x) => x.minor > 0 && x.minor <= left);
  return (
    <MoneyForm
      p={p}
      action={giveBackAction}
      extra={{
        how: byCard ? how : "hand",
        ...(payment ? { paymentId: payment.id } : {}),
        ...(beyond > 0 ? { then } : {}),
      }}
      submit={minor > 0 ? tp("giveAmountBack", { amount: p.amount(minor) }) : tp("giveBack")}
      tone="danger"
      onOk={({ back }) => {
        if (back?.refused)
          p.onDone(
            `${t("refused", { amount: p.amount(back.refusedMinor) })} ${say(back.refused)}`,
            true,
          );
        else if (back && back.leftMinor > 0)
          p.onDone(t("onlyPart", { amount: p.amount(back.refundedMinor) }), true);
        else p.onDone(tp("backDone"));
      }}
    >
      <AmountField p={p} minor={p.minor} max={left} others={amounts} onType={setTyped} />
      {byCard ? (
        <Choices
          label={t("how")}
          value={how}
          onChange={setHow}
          testId="back-how"
          options={[
            { value: "card" as const, label: t("card"), hint: t("cardHint") },
            { value: "hand" as const, label: t("hand"), hint: t("handHint") },
          ]}
        />
      ) : (
        <Description>{t("onlyByHand")}</Description>
      )}
      {byHand ? (
        <HandedOver
          key={byHand.paymentId}
          label={t("method")}
          defaultValue={
            paidBy?.byProcessor
              ? "bank_transfer"
              : (HANDED_OVER.find((x) => x === paidBy?.method) ?? "bank_transfer")
          }
        />
      ) : null}
      {beyond > 0 ? (
        <Choices
          label={tp("andThen")}
          value={then}
          onChange={setThen}
          testId="back-then"
          options={(["less", "owed"] as const).map((v) => ({
            value: v,
            label: tp(`then.${v}`, { amount: p.amount(beyond) }),
            hint: tp(`thenHint.${v}`),
          }))}
        />
      ) : null}
      <Line
        name="reason"
        label={tp("why")}
        hint={less ? t("whyRead", { name: p.guest }) : tp("whyHint")}
        required={less}
      />
      {effects.length > 0 ? (
        <ul className="flex flex-col gap-1 text-sm text-muted" data-testid="back-effects">
          {effects.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      ) : null}
    </MoneyForm>
  );
}

function CardForm(p: DialogProps & { payment: Planned }) {
  const t = useTranslations("reservations.pay");
  return (
    <MoneyForm
      p={p}
      action={chargeCardAction}
      extra={{ id: p.payment.id }}
      submit={t("chargeCard")}
      onOk={() => p.onDone(t("cardCharged"))}
    />
  );
}
