"use client";

import { useId, useOptimistic, useState, useTransition } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { MoneyMove, MoneyReason } from "@pms/core";
import {
  Alert,
  Button,
  Checkbox,
  DateInput,
  Description,
  Dialog,
  Segmented,
  Select,
  Switch,
  cn,
} from "@/components/ui";
import { dateThere, day, dayMonth, moment } from "@/lib/format";
import type { BookingMoney } from "@/server/booking-money";
import {
  addChargeAction,
  askPaymentAction,
  askWhenDueAction,
  chargeCardAction,
  dropPaymentAction,
  emailPaymentAction,
  giveBackAction,
  paymentLinkAction,
  recordPaymentAction,
} from "../money.actions";
import {
  Actions,
  AmountField,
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
  hasEmail: boolean;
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
    | "balance"
    | "moves"
    | "unplannedMinor"
    | "card"
    | "underWay"
    | "online"
    | "asks"
    | "askGuest"
    | "bills"
    | "can"
  >;
}

type Received = Extract<MoneyMove, { kind: "received" }>;
type Planned = Extract<MoneyMove, { kind: "planned" }>;
type Open =
  | { do: "record" }
  | { do: "ask" }
  | { do: "charge" }
  | { do: "back"; payment: Received; minor: number }
  | { do: "card"; payment: Planned }
  | { do: "link"; url: string; asked?: string }
  | null;

export function Payments(p: PaymentsProps) {
  const t = useTranslations("reservations");
  const [open, setOpen] = useState<Open>(null);
  const { money: m } = p;
  const hands = useMoneyHands({ ...p, currency: m.currency });
  const { amount, form, pending, start, failed } = hands;

  const credit = m.balance.kind === "credit" ? m.balance.creditMinor : 0;
  const giveable = m.moves
    .filter((x): x is Received => x.kind === "received" && x.leftMinor > 0)
    .sort((a, b) => (b.leftMinor >= credit ? 1 : 0) - (a.leftMinor >= credit ? 1 : 0))
    .at(0);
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
              {!p.live && giveable?.byProcessor ? ` ${t("pay.onItsWay")}` : ""}
            </p>
            {m.can.giveBack && giveable ? (
              <Button
                size="sm"
                variant="secondary"
                onClick={() =>
                  setOpen({
                    do: "back",
                    payment: giveable,
                    minor: Math.min(credit, giveable.leftMinor),
                  })
                }
              >
                {t("pay.giveAmountBack", { amount: amount(credit) })}
              </Button>
            ) : null}
          </div>
        </Alert>
      ) : null}

      {m.moves.length + (m.unplannedMinor > 0 ? 1 : 0) === 0 ? (
        p.collects?.by === "ota" ? null : (
          <p className="text-sm text-muted">{t("pay.nothing")}</p>
        )
      ) : (
        <ul className="flex flex-col divide-y divide-border/70 border-y border-border/70">
          {m.moves.map((x) => (
            <li key={x.id} data-move={x.kind} className="flex flex-col gap-2 py-3 text-sm">
              <Move move={x} {...p} amount={amount} />
              {x.kind === "received" && x.leftMinor > 0 && m.can.giveBack ? (
                <Actions>
                  <Button
                    size="sm"
                    variant="ghost"
                    data-testid="give-back"
                    aria-label={t("pay.giveBackOf", { amount: amount(x.amountMinor) })}
                    onClick={() => setOpen({ do: "back", payment: x, minor: x.leftMinor })}
                  >
                    {t("pay.giveBack")}
                  </Button>
                </Actions>
              ) : null}
              {x.kind === "planned" && m.can.bill ? (
                <Actions>
                  {m.asks && p.hasEmail ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={pending}
                      data-testid="email-link"
                      onClick={() =>
                        hands.press(
                          () => emailPaymentAction(form({ id: x.id })),
                          t("pay.sentTo", { name: p.guest }),
                        )
                      }
                    >
                      {x.asks > 0 ? t("pay.emailAgain") : t("pay.emailLink")}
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
          {m.unplannedMinor > 0 ? (
            <li data-move="unplanned" className="py-3 text-sm">
              <Row
                dot="open"
                title={p.ahead ? t("pay.atProperty") : t("pay.stillOpen")}
                sub={t("pay.notAsked")}
                amount={amount(m.unplannedMinor)}
              />
            </li>
          ) : null}
        </ul>
      )}

      {m.askGuest !== null && p.hasEmail && m.can.bill ? (
        <AskWhenDue ask={m.askGuest} name={p.guest} form={form} onFail={failed} />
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
        onDone={(text) => {
          setOpen(null);
          hands.show({ text });
        }}
        onLink={(url, asked) => setOpen({ do: "link", url, ...(asked ? { asked } : {}) })}
      />
      {hands.around}
    </section>
  );
}

function Move({
  move: x,
  guest,
  hasEmail,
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
      <Row
        dot="back"
        title={t("pay.given")}
        sub={list(
          on(x.at),
          x.byProcessor ? t("pay.toCard") : t(`folio.methods.${x.method}`),
          x.why,
        )}
        amount={amount(-x.amountMinor)}
        struck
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
  const today = x.dueOn === m.today;
  const since = m.underWay[x.id];
  const card = m.card?.name ?? t("pay.cardOnFile");
  const next = since
    ? t("pay.underWay", { when: moment(since, locale, m.timezone) })
    : x.refused
      ? t("pay.refused", { reason: t(`pay.refusal.${x.refused}`) })
      : x.asks > 0
        ? t("pay.askedOn", {
            n: x.asks,
            date: x.askedAt ? on(x.askedAt) : dayMonth(x.dueOn, locale),
          })
        : x.overdue
          ? null
          : m.online && m.card && !x.reason.request
            ? t(today ? "pay.willChargeToday" : "pay.willCharge", { card })
            : m.askGuest && hasEmail
              ? t(today ? "pay.willAskToday" : "pay.willAsk", { name: guest })
              : t("pay.nobodyAsks");
  return (
    <Row
      dot={x.overdue || x.refused ? "late" : "open"}
      title={why}
      sub={
        <>
          <span className={cn(x.overdue && "font-semibold text-danger")}>
            {x.overdue
              ? t("pay.wasDue", { date: day(x.dueOn, locale) })
              : today
                ? t("pay.dueToday")
                : t("pay.due", { date: day(x.dueOn, locale) })}
          </span>
          {next ? ` · ${next}` : ""}
        </>
      }
      amount={amount(x.amountMinor)}
    />
  );
}

/** Whether the guest is mailed on the day an amount is due: saved as it is pressed. */
function AskWhenDue({
  ask,
  name,
  form,
  onFail,
}: {
  ask: boolean;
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
      description={t("askWhenDueHint")}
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
    onDone: (text: string) => void;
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
    : open.do === "back"
      ? open.payment.byProcessor
        ? t("backCard")
        : t("backByHand")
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
      {p.hasEmail ? (
        <Checkbox name="email" defaultChecked testId="ask-email">
          {t("emailNow", { name: p.guest })}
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

function BackForm(p: DialogProps & { payment: Received; minor: number }) {
  const t = useTranslations("reservations.pay");
  const ids = useId();
  // money the guest had too much of goes back without touching the price
  const asks = p.credit < p.payment.leftMinor;
  return (
    <MoneyForm
      p={p}
      action={giveBackAction}
      extra={{ paymentId: p.payment.id }}
      submit={t("backSave")}
      tone="danger"
      onOk={() => p.onDone(t("backDone"))}
    >
      <AmountField p={p} minor={p.minor} max={p.payment.leftMinor} />
      <Line name="reason" label={t("why")} hint={t("whyHint")} required />
      {asks ? (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1.5 text-sm font-semibold">{t("andThen")}</legend>
          {(["less", "owed"] as const).map((v) => (
            <label key={v} className="flex items-start gap-2.5 text-sm">
              <input
                type="radio"
                name="then"
                value={v}
                defaultChecked={v === "less"}
                aria-describedby={`${ids}-${v}`}
                className="mt-0.5 size-4 accent-accent"
              />
              <span>
                {t(`then.${v}`)}
                <span id={`${ids}-${v}`} className="block text-xs text-muted">
                  {t(`thenHint.${v}`)}
                </span>
              </span>
            </label>
          ))}
        </fieldset>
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
