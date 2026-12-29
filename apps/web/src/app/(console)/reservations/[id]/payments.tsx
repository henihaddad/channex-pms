"use client";

import {
  useId,
  useOptimistic,
  useState,
  useTransition,
  type FormEvent,
  type ReactNode,
} from "react";
import { useLocale, useTranslations } from "next-intl";
import type { MoneyMove, MoneyReason } from "@pms/core";
import {
  Alert,
  Button,
  Checkbox,
  DateInput,
  Description,
  Dialog,
  FieldError,
  Input,
  Label,
  Segmented,
  Select,
  Switch,
  cn,
  useToast,
} from "@/components/ui";
import { priceInput } from "@/components/calendar-price";
import { dateThere, day, dayMonth, exactMoney, moment } from "@/lib/format";
import { usePasswordAgain, type PasswordNeeded } from "@/components/password-again";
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
  settleHeldAction,
  type MoneyDone,
} from "../money.actions";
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

type Received = Extract<MoneyMove, { kind: "received" | "held" }>;
type Planned = Extract<MoneyMove, { kind: "planned" }>;
type Open =
  | { do: "record" }
  | { do: "ask" }
  | { do: "charge" }
  | { do: "back"; payment: Received; minor: number }
  | { do: "take" | "letGo"; payment: Received }
  | { do: "card"; payment: Planned }
  | { do: "link"; url: string; asked?: string }
  | null;

export function Payments(p: PaymentsProps) {
  const t = useTranslations("reservations");
  const locale = useLocale();
  const [open, setOpen] = useState<Open>(null);
  const [toast, show] = useToast();
  const [password, withPassword] = usePasswordAgain();
  const [pending, start] = useTransition();
  const { money: m } = p;
  const amount = (minor: number) => exactMoney(minor, m.currency, locale);
  const form = (extra: Record<string, string> = {}): FormData => {
    const fd = new FormData();
    for (const [k, v] of Object.entries({
      bookingId: p.bookingId,
      propertyId: p.propertyId,
      ...extra,
    }))
      fd.set(k, v);
    return fd;
  };
  const say = (r: MoneyDone | void, text: string) =>
    show(r && !r.ok ? { text: r.error, error: true } : { text });
  const failed = () => show({ text: t("pay.failed"), error: true });

  const copyLink = (id: string) =>
    start(async () => {
      const r = await paymentLinkAction(form({ id })).catch(() => null);
      if (!r) return failed();
      try {
        await navigator.clipboard.writeText(r.url);
        show({ text: t("pay.copied") });
      } catch {
        // a browser that lets nobody write to the clipboard after a wait: the link itself, then
        setOpen({ do: "link", url: r.url });
      }
    });
  const email = (id: string) =>
    start(async () =>
      say(
        await emailPaymentAction(form({ id })).catch(() => ({
          ok: false as const,
          error: t("pay.failed"),
        })),
        t("pay.sentTo", { name: p.guest }),
      ),
    );
  const drop = (id: string) =>
    start(async () => {
      await dropPaymentAction(form({ id })).catch(failed);
    });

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
              {x.kind === "held" && m.can.giveBack ? (
                <Actions>
                  <Button size="sm" onClick={() => setOpen({ do: "take", payment: x })}>
                    {t("pay.take")}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setOpen({ do: "letGo", payment: x })}
                  >
                    {t("pay.letGo")}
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
                      onClick={() => email(x.id)}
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
                      onClick={() => copyLink(x.id)}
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
                      onClick={() => drop(x.id)}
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
        amount={amount}
        form={form}
        withPassword={withPassword}
        onClose={() => setOpen(null)}
        onDone={(text) => {
          setOpen(null);
          show({ text });
        }}
        onLink={(url, asked) => setOpen({ do: "link", url, ...(asked ? { asked } : {}) })}
      />
      {password}
      {toast}
    </section>
  );
}

const Actions = ({ children }: { children: ReactNode }) => (
  <div className="flex flex-wrap gap-1.5 ps-5">{children}</div>
);

function Row({
  dot,
  title,
  sub,
  amount,
  struck = false,
}: {
  dot: "in" | "held" | "back" | "open" | "late";
  title: ReactNode;
  sub: ReactNode;
  amount: string;
  struck?: boolean;
}) {
  return (
    <div className="flex items-baseline gap-2.5">
      <span
        aria-hidden="true"
        className={cn(
          "size-2.5 shrink-0 translate-y-px rounded-full",
          {
            in: "bg-success",
            held: "border-2 border-accent",
            back: "bg-muted/50",
            open: "border-2 border-border-control",
            late: "border-2 border-danger",
          }[dot],
        )}
      />
      <div className="min-w-0 flex-1">
        <p className="font-medium">
          <bdi>{title}</bdi>
        </p>
        <p className="text-xs text-muted">{sub}</p>
      </div>
      <bdi dir="ltr" className={cn("font-semibold tabular-nums", struck && "text-muted")}>
        {amount}
      </bdi>
    </div>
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
  if (x.kind !== "planned") {
    const back = x.amountMinor - x.leftMinor;
    const method = t(`folio.methods.${x.method}`);
    return (
      <Row
        dot={x.kind === "held" ? "held" : "in"}
        title={x.kind === "held" ? t("pay.held") : (why ?? method)}
        sub={list(
          on(x.at),
          x.kind === "held" || why ? method : null,
          x.kind === "held" ? t("pay.heldHint") : null,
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

type DialogProps = PaymentsProps & {
  open: Open;
  due: number;
  credit: number;
  amount: (minor: number) => string;
  form: (extra?: Record<string, string>) => FormData;
  /** Sends it, asking for the password first where money moves. */
  withPassword: <R extends PasswordNeeded>(send: () => Promise<R>) => Promise<R>;
  onClose: () => void;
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
            : open.do === "take"
              ? t("takeTitle")
              : open.do === "letGo"
                ? t("letGoTitle", { amount: p.amount(open.payment.amountMinor) })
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
      : open.do === "take"
        ? t("takeHint")
        : open.do === "letGo"
          ? t("letGoHint")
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
      {open?.do === "take" || open?.do === "letGo" ? (
        <HeldForm {...p} payment={open.payment} take={open.do === "take"} />
      ) : null}
      {open?.do === "card" ? <CardForm {...p} payment={open.payment} /> : null}
      {open?.do === "link" ? <LinkBox url={open.url} onClose={p.onClose} /> : null}
    </Dialog>
  );
}

/** A dialog's form: what was typed stays when the answer is an error, which is said under it. */
function MoneyForm({
  p,
  action,
  extra,
  submit,
  tone = "primary",
  onOk,
  children,
}: {
  p: DialogProps;
  action: (fd: FormData) => Promise<MoneyDone>;
  extra?: Record<string, string>;
  submit: string;
  tone?: "primary" | "danger";
  onOk: (r: Extract<MoneyDone, { ok: true }>) => void;
  children?: ReactNode;
}) {
  const t = useTranslations("reservations.pay");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const send = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    for (const [k, v] of p.form(extra)) fd.set(k, v);
    setError(null);
    start(async () => {
      const r = await p
        .withPassword(() => action(fd))
        .catch(() => ({ ok: false as const, error: t("failed") }));
      if (r.ok) onOk(r);
      else setError(r.error);
    });
  };
  return (
    <form onSubmit={send} className="flex flex-col gap-4">
      {children}
      <FieldError>{error}</FieldError>
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="secondary" onClick={p.onClose}>
          {t("close")}
        </Button>
        <Button
          type="submit"
          disabled={pending}
          aria-busy={pending || undefined}
          data-testid="money-submit"
          className={cn(tone === "danger" && "bg-danger hover:bg-danger/90")}
        >
          {pending ? t("working") : submit}
        </Button>
      </div>
    </form>
  );
}

function AmountField({
  p,
  minor,
  max,
  others = [],
}: {
  p: DialogProps;
  /** What the field starts with; empty when there is nothing to suggest. */
  minor: number;
  max?: number;
  /** Other amounts it is likely to be, one press each. */
  others?: ReadonlyArray<{ label: string; minor: number }>;
}) {
  const t = useTranslations("reservations.pay");
  const locale = useLocale();
  const id = useId();
  const currency = p.money.currency;
  const typed = (x: number) => (x > 0 ? priceInput(x, currency, locale) : "");
  const [value, setValue] = useState(typed(minor));
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{t("amountIn", { currency })}</Label>
      <Input
        id={id}
        name="amount"
        required
        inputMode="decimal"
        autoComplete="off"
        dir="ltr"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        aria-describedby={max === undefined ? undefined : `${id}-max`}
        data-testid="money-amount"
        className="w-40 text-start"
      />
      {others
        .filter((o) => typed(o.minor) !== value)
        .map((o) => (
          <button
            key={o.label}
            type="button"
            data-testid="other-amount"
            onClick={() => setValue(typed(o.minor))}
            className="w-fit text-xs font-semibold text-accent hover:underline pointer-coarse:min-h-11"
          >
            {o.label}
          </button>
        ))}
      {max === undefined ? null : (
        <Description id={`${id}-max`}>{t("atMost", { amount: p.amount(max) })}</Description>
      )}
    </div>
  );
}

function Line({
  name,
  label,
  hint,
  required,
  defaultValue,
}: {
  name: string;
  label: string;
  hint?: string;
  required?: boolean;
  defaultValue?: string;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        name={name}
        required={required}
        maxLength={200}
        defaultValue={defaultValue}
        aria-describedby={hint ? `${id}-hint` : undefined}
      />
      {hint ? <Description id={`${id}-hint`}>{hint}</Description> : null}
    </div>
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
      <Checkbox name="hold">{t("pay.hold")}</Checkbox>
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

function HeldForm(p: DialogProps & { payment: Received; take: boolean }) {
  const t = useTranslations("reservations.pay");
  return (
    <MoneyForm
      p={p}
      action={settleHeldAction}
      extra={{ paymentId: p.payment.id, action: p.take ? "take" : "let_go" }}
      submit={p.take ? t("take") : t("letGo")}
      onOk={() => p.onDone(p.take ? t("taken") : t("letGone"))}
    >
      {p.take ? (
        <AmountField p={p} minor={p.payment.amountMinor} max={p.payment.amountMinor} />
      ) : null}
      <Line
        name="reason"
        label={t("why")}
        required
        {...(p.take ? {} : { defaultValue: t("allFine") })}
      />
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

/** The address of the payment page, to paste in any message. */
function LinkBox({ url, onClose }: { url: string; onClose: () => void }) {
  const t = useTranslations("reservations.pay");
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-col gap-4">
      <Input
        readOnly
        value={url}
        dir="ltr"
        aria-label={t("linkTitle")}
        data-testid="payment-url"
        onFocus={(e) => e.currentTarget.select()}
      />
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onClose}>
          {t("close")}
        </Button>
        <Button
          type="button"
          onClick={() =>
            void navigator.clipboard.writeText(url).then(
              () => setCopied(true),
              () => setCopied(false),
            )
          }
        >
          {copied ? t("copied") : t("copyLink")}
        </Button>
      </div>
    </div>
  );
}
