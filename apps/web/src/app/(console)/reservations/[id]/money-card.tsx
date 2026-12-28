import type { ReactNode } from "react";
import { getLocale, getTranslations } from "next-intl/server";
import type { DepositView, StaffMoneyView } from "@pms/jobs";
import Link from "@/components/link";
import {
  Card,
  Chip,
  ConfirmSubmit,
  DateInput,
  Field,
  LinkButton,
  Select,
  SubmitButton,
  cn,
  longLabel,
} from "@/components/ui";
import { minorToDecimal } from "@/lib/amounts";
import { capital, dayInText, exactMoney } from "@/lib/format";
import { headline, leftToGiveBack, whatNext, type SayMoney } from "./money-words";
import { MoneyDesk, MoneyForm, Panel, PanelButton } from "./money-forms";
import {
  askDepositAction,
  askToPayAction,
  cashDepositAction,
  chargeCardAction,
  depositLinkAction,
  forgetCardAction,
  payLinkAction,
  recordPaymentAction,
  usePlanAction,
  waiveDepositAction,
} from "./money.actions";
import { Kbd } from "./panels";

/** What the person looking may do with money: buttons they may not press are not drawn. */
export interface MoneyRights {
  /** Ask, charge and record (`payment:capture`). */
  collect: boolean;
  /** Give back and settle a deposit (`payment:refund`). */
  refund: boolean;
}

const wrap = (children: ReactNode) => (
  <svg
    viewBox="0 0 24 24"
    width="14"
    height="14"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.25"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {children}
  </svg>
);
const GLYPHS = {
  done: {
    icon: wrap(<path d="m5 13 4 4L19 7" />),
    look: "bg-success-soft text-success-soft-foreground",
  },
  back: {
    icon: wrap(<path d="M9 7 4 12l5 5M4 12h11a5 5 0 0 1 0 10" />),
    look: "bg-default text-muted",
  },
  refused: {
    icon: wrap(<path d="M12 7v6M12 17h.01" />),
    look: "bg-danger-soft text-danger-soft-foreground",
  },
  late: {
    icon: wrap(<path d="M12 7v6M12 17h.01" />),
    look: "bg-danger-soft text-danger-soft-foreground",
  },
  due: {
    icon: wrap(<path d="M12 7v5l3 2" />),
    look: "bg-warning-soft text-warning-soft-foreground",
  },
  later: { icon: wrap(<path d="M12 7v5l3 2" />), look: "bg-default text-muted" },
} as const;

interface Row {
  key: string;
  glyph: keyof typeof GLYPHS;
  title: string;
  hint: string | null;
  amount: string;
}

/** What came in and went back, then what is still to come, one line each in the order of the days. */
function rowsOf(m: StaffMoneyView, say: SayMoney, locale: string): Row[] {
  const cash = (minor: number) => exactMoney(minor, m.currency, locale);
  const on = (iso: string) => dayInText(iso, locale);
  const by = (method: string) => say(`list.method.${method}`);
  return [
    ...m.moves.map((x): Row => {
      const values = { method: by(x.method), date: on(x.on) };
      if (x.state === "refused")
        return {
          key: x.id,
          glyph: "refused",
          title: say("list.refused"),
          hint: say("list.refusedHint"),
          amount: cash(x.amountMinor),
        };
      return {
        key: x.id,
        glyph: x.amountMinor < 0 ? "back" : "done",
        title:
          x.state === "sending"
            ? say("list.sending")
            : say(x.amountMinor < 0 ? "list.back" : "list.got", values),
        hint: x.reason,
        amount: cash(x.amountMinor),
      };
    }),
    ...m.owed.lines
      .filter((l) => l.openMinor > 0)
      .map((l): Row => ({
        key: l.id,
        glyph: l.state === "late" ? "late" : l.state === "due" ? "due" : "later",
        title:
          l.state === "due"
            ? say("list.due")
            : say(l.state === "late" ? "list.late" : "list.later", { date: on(l.dueOn) }),
        hint:
          l.openMinor < l.amountMinor
            ? say("list.partly", {
                paid: cash(l.amountMinor - l.openMinor),
                amount: cash(l.amountMinor),
              })
            : null,
        amount: cash(l.openMinor),
      })),
    ...(m.owed.onArrivalMinor > 0
      ? [
          {
            key: "arrival",
            glyph: "later" as const,
            title: say("list.arrival"),
            hint: null,
            amount: cash(m.owed.onArrivalMinor),
          },
        ]
      : []),
  ];
}

/**
 * The money of one stay (spec 08 §8.9; persona: front office): what it costs, what came in and what
 * is to come, what happens next and by whom, and the few things to do about it. Everything a guest
 * reads on their own page comes from the same numbers.
 */
export async function MoneyCard({
  money: m,
  stay,
  name,
  channel,
  payout,
  rights,
  folios,
  price,
  className,
  children,
}: {
  money: StaffMoneyView;
  stay: { bookingId: string; propertyId: string };
  name: string;
  channel: string;
  /** How a channel that collects pays the host: `bank_transfer` or a virtual `credit_card`. */
  payout: string | null;
  rights: MoneyRights;
  /** More than one when the bill was split between two people who pay. */
  folios: ReadonlyArray<{ id: string; label: string }>;
  /** What the price is made of. */
  price: ReactNode;
  className?: string;
  /** The bill in detail: charges, invoices, splitting it. */
  children: ReactNode;
}) {
  const [t, locale] = await Promise.all([getTranslations("reservations.money"), getLocale()]);
  const say = t as unknown as SayMoney;
  const head = headline(m, channel, say, locale);
  const next = whatNext(m, { name, channel, payout }, say, locale);
  const rows = rowsOf(m, say, locale);
  return (
    <Card
      id="money"
      title={t("title")}
      actions={
        <Chip color={head.color} data-testid="money-state" data-state={head.state}>
          {head.text}
        </Chip>
      }
      className={cn("flex scroll-mt-20 flex-col gap-5", className)}
    >
      <MoneyDesk labels={{ link: t("link"), copy: t("copy"), copied: t("copied") }}>
        {price}
        {rows.length > 0 ? (
          <section aria-labelledby="payments-title">
            <h3 id="payments-title" className="mb-1 text-sm font-semibold">
              {t("list.title")}
            </h3>
            <ol className="flex flex-col text-sm" data-testid="payments">
              {rows.map((r) => (
                <li
                  key={r.key}
                  data-state={r.glyph}
                  className="flex items-start gap-3 border-b border-border/70 py-2.5 last:border-b-0"
                >
                  <span
                    className={cn(
                      "mt-px flex size-5 shrink-0 items-center justify-center rounded-full",
                      GLYPHS[r.glyph].look,
                    )}
                  >
                    {GLYPHS[r.glyph].icon}
                  </span>
                  <span className="min-w-0 flex-1">
                    {r.title}
                    {r.hint ? <span className="block text-xs text-muted">{r.hint}</span> : null}
                  </span>
                  <span
                    className={cn(
                      "tabular-nums",
                      r.glyph === "done" || r.glyph === "back" ? "font-medium" : "text-muted",
                      (r.glyph === "late" || r.glyph === "refused") && "font-semibold text-danger",
                    )}
                  >
                    {r.amount}
                  </span>
                </li>
              ))}
            </ol>
          </section>
        ) : null}
        {next.text.length > 0 ? (
          <div
            className={cn(
              "rounded-control px-4 py-3 text-sm",
              next.turn === "ours"
                ? "bg-warning-soft text-warning-soft-foreground"
                : "bg-surface-secondary",
            )}
            data-testid="money-next"
            data-turn={next.turn}
          >
            <p className="font-semibold">{t("nextTitle")}</p>
            <p>
              {next.text.join(" ")}
              {next.turn === "ours" && (m.quiet === "off" || m.quiet === "no_way_to_pay") ? (
                <>
                  {" "}
                  <Link href="/financials/payment-plans" className="font-semibold underline">
                    {t("plansLink")}
                  </Link>
                </>
              ) : null}
            </p>
          </div>
        ) : null}
        <Buttons
          money={m}
          stay={stay}
          name={name}
          rights={rights}
          folios={folios}
          say={say}
          locale={locale}
        />
        {m.deposit ? (
          <Deposit
            money={m}
            deposit={m.deposit}
            stay={stay}
            name={name}
            rights={rights}
            say={say}
            locale={locale}
          />
        ) : null}
        {children}
      </MoneyDesk>
    </Card>
  );
}

interface PartProps {
  money: StaffMoneyView;
  stay: { bookingId: string; propertyId: string };
  name: string;
  rights: MoneyRights;
  say: SayMoney;
  locale: string;
}

/** What to do about it: the first button is the one that moves this stay on. */
function Buttons({
  money: m,
  stay,
  name,
  rights,
  folios,
  say,
  locale,
}: PartProps & { folios: ReadonlyArray<{ id: string; label: string }> }) {
  const due = m.balance.kind === "due" ? m.balance.dueMinor : 0;
  const now = m.owed.nowMinor || due;
  const amount = exactMoney(now, m.currency, locale);
  const back = leftToGiveBack(m);
  const pays = rights.collect && due > 0 && !m.underWay;
  const asks = pays && m.canAsk;
  const card = pays ? m.card : null;
  const canGiveBack = rights.refund && m.back.cardMinor + m.back.handMinor > 0;
  const over = m.stay.off || m.stay.departure < m.today;
  const reachable = m.quiet !== "channel" && m.quiet !== "forgotten";
  const mayHold =
    rights.collect && !over && reachable && (!m.deposit || m.deposit.state === "waived");
  if (!pays && !canGiveBack && !mayHold) return null;
  // money of theirs comes before money of ours; with a kept card, charging it beats asking
  const first =
    back > 0 && canGiveBack ? "back" : m.owed.nowMinor === 0 ? null : card ? "charge" : "ask";
  return (
    <div className="flex flex-col gap-3" data-testid="money-buttons">
      <div className="flex flex-wrap gap-2">
        {canGiveBack ? (
          <LinkButton
            href={`/reservations/${stay.bookingId}/give-back`}
            variant={first === "back" ? "primary" : "secondary"}
            className={first === "back" ? undefined : "order-last"}
            data-testid="give-back"
          >
            {say("back")}
          </LinkButton>
        ) : null}
        {card ? (
          <MoneyForm action={chargeCardAction} stay={stay}>
            <ConfirmSubmit
              size="md"
              variant={first === "charge" ? "primary" : "secondary"}
              confirmVariant="primary"
              title={say("chargeTitle", { amount, card: card.label })}
              body={capital(say("chargeBody", { name }), locale)}
              confirmLabel={say("charge", { amount, card: card.label })}
              cancelLabel={say("notNow")}
              pendingLabel={say("charging")}
              password
              testId="charge-card"
              className={longLabel}
            >
              {say("charge", { amount, card: card.label })}
            </ConfirmSubmit>
          </MoneyForm>
        ) : null}
        {asks ? (
          <MoneyForm action={askToPayAction} stay={stay}>
            <SubmitButton
              variant={first === "ask" ? "primary" : "secondary"}
              pendingLabel={say("asking")}
              testId="ask-to-pay"
              className={longLabel}
            >
              {say("ask", { name, amount })}
            </SubmitButton>
          </MoneyForm>
        ) : null}
        {pays ? (
          <PanelButton
            name="record"
            hotkey="$"
            testId="record-payment"
            variant={first === "ask" && !asks ? "primary" : "secondary"}
          >
            {say("record")}
            <Kbd>$</Kbd>
          </PanelButton>
        ) : null}
        {pays && reachable && m.quiet !== "no_way_to_pay" ? (
          <MoneyForm action={payLinkAction} stay={stay}>
            <SubmitButton variant="secondary" testId="get-pay-link">
              {say("link")}
            </SubmitButton>
          </MoneyForm>
        ) : null}
        {pays && m.plan && !m.stay.off ? (
          <MoneyForm action={usePlanAction} stay={stay}>
            <SubmitButton variant="secondary" testId="use-plan" className={longLabel}>
              {say("plan", { name: m.plan.name })}
            </SubmitButton>
          </MoneyForm>
        ) : null}
        {mayHold ? (
          <PanelButton name="deposit" testId="add-deposit">
            {say("deposit.askTitle")}
          </PanelButton>
        ) : null}
      </div>
      {pays ? (
        <Panel name="record">
          <MoneyForm
            action={recordPaymentAction}
            stay={stay}
            sure={say("sure")}
            className="flex flex-col gap-3"
            testId="record-form"
          >
            <p className="text-xs text-muted">{say("recordHint")}</p>
            <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-3">
              <Field
                label={say("amount", { currency: m.currency })}
                name="amount"
                inputMode="decimal"
                autoComplete="off"
                defaultValue={minorToDecimal(now, m.currency)}
                testId="payment-amount"
              />
              <Select label={say("how")} name="method" defaultValue="cash" testId="payment-method">
                <option value="cash">{say("byCash")}</option>
                <option value="bank_transfer">{say("byTransfer")}</option>
                <option value="card">{say("byTerminal")}</option>
              </Select>
              <DateInput
                name="date"
                label={say("receivedOn")}
                defaultValue={m.today}
                max={m.today}
              />
              {folios.length > 1 ? (
                <Select label={say("whose")} name="folioId">
                  {folios.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.label}
                    </option>
                  ))}
                </Select>
              ) : null}
            </div>
            <span>
              <SubmitButton pendingLabel={say("saving")} testId="save-payment">
                {say("save")}
              </SubmitButton>
            </span>
          </MoneyForm>
        </Panel>
      ) : null}
      {mayHold ? (
        <Panel name="deposit">
          <MoneyForm action={askDepositAction} stay={stay} className="flex flex-col gap-3">
            <p className="text-xs text-muted">{say("deposit.askHint")}</p>
            <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-3">
              <Field
                label={say("amount", { currency: m.currency })}
                name="amount"
                id="deposit-amount"
                inputMode="decimal"
                autoComplete="off"
                testId="deposit-amount"
              />
              <Field
                label={say("deposit.opens")}
                name="opens"
                type="number"
                min={0}
                max={365}
                defaultValue={2}
              />
              <Field
                label={say("deposit.returns")}
                name="returns"
                type="number"
                min={0}
                max={60}
                defaultValue={1}
              />
            </div>
            <span>
              <SubmitButton pendingLabel={say("saving")} testId="ask-deposit">
                {say("deposit.ask")}
              </SubmitButton>
            </span>
          </MoneyForm>
        </Panel>
      ) : null}
      {m.card && rights.collect ? (
        <MoneyForm
          action={forgetCardAction}
          stay={stay}
          className="flex flex-wrap items-center gap-2"
        >
          <span className="text-xs text-muted">{say("card", { card: m.card.label })}</span>
          <ConfirmSubmit
            variant="ghost"
            className="h-auto px-0 text-xs underline"
            title={say("forgetTitle", { card: m.card.label })}
            body={say("forgetBody")}
            confirmLabel={say("forgetConfirm")}
            cancelLabel={say("notNow")}
            testId="forget-card"
            aria-label={say("forget", { card: m.card.label })}
          >
            {say("forgetIt")}
          </ConfirmSubmit>
        </MoneyForm>
      ) : null}
    </div>
  );
}

const DEPOSIT_COLOUR: Record<DepositView["state"], "default" | "warning" | "info"> = {
  asked: "warning",
  held: "info",
  settling: "default",
  returned: "default",
  kept: "default",
  part_kept: "default",
  waived: "default",
  lapsed: "warning",
};

/** Where the deposit is, when it goes back by itself, and what else can become of it. */
function depositSentences(
  m: StaffMoneyView,
  d: DepositView,
  name: string,
  say: SayMoney,
  locale: string,
) {
  const on = (iso: string) => dayInText(iso, locale);
  const cash = (minor: number) => exactMoney(minor, m.currency, locale);
  switch (d.state) {
    case "asked":
      return d.willBe
        ? [
            d.open
              ? capital(say("deposit.say.canNow", { name }), locale)
              : capital(say("deposit.say.canFrom", { name, date: on(d.opensOn) }), locale),
            say(d.willBe === "hold" ? "deposit.say.willHold" : "deposit.say.willCharge"),
          ]
        : [say("deposit.say.noCard")];
    case "held":
      return [
        ...(d.problem ? [say("deposit.say.problem")] : []),
        say(`deposit.say.${d.how ?? "cash"}`),
        ...(d.how === "cash" ? [] : [say("deposit.say.returnOn", { date: on(d.returnOn) })]),
      ];
    case "settling":
      return [say("deposit.say.settling")];
    case "kept":
    case "part_kept":
      return [say("deposit.say.kept", { amount: cash(d.keptMinor), reason: d.reason ?? "" })];
    case "lapsed":
      return [say("deposit.say.lapsed")];
    default:
      return [];
  }
}

function Deposit({
  money: m,
  deposit: d,
  stay,
  name,
  rights,
  say,
  locale,
}: PartProps & { deposit: DepositView }) {
  const sentences = depositSentences(m, d, name, say, locale);
  return (
    <section
      aria-labelledby="deposit-title"
      className="flex flex-col gap-2 border-t border-border pt-4 text-sm"
      data-testid="deposit"
      data-state={d.state}
    >
      <div className="flex items-center justify-between gap-3">
        <h3 id="deposit-title" className="font-semibold">
          {say("deposit.title")} · {exactMoney(d.amountMinor, m.currency, locale)}
        </h3>
        <Chip color={DEPOSIT_COLOUR[d.state]}>{say(`deposit.state.${d.state}`)}</Chip>
      </div>
      {sentences.length > 0 ? <p className="text-muted">{sentences.join(" ")}</p> : null}
      {d.state === "asked" && rights.collect ? (
        <div className="flex flex-wrap gap-2">
          {d.willBe && d.open && m.canAsk ? (
            <MoneyForm action={depositLinkAction} stay={stay}>
              <SubmitButton
                variant="secondary"
                size="sm"
                pendingLabel={say("asking")}
                testId="send-deposit-link"
              >
                {say("deposit.send")}
              </SubmitButton>
            </MoneyForm>
          ) : null}
          <MoneyForm action={cashDepositAction} stay={stay}>
            <SubmitButton variant="secondary" size="sm" testId="deposit-cash">
              {say("deposit.cash")}
            </SubmitButton>
          </MoneyForm>
          <MoneyForm action={waiveDepositAction} stay={stay}>
            <SubmitButton variant="ghost" size="sm" testId="deposit-waive">
              {say("deposit.waive")}
            </SubmitButton>
          </MoneyForm>
        </div>
      ) : null}
      {d.state === "held" && rights.refund ? (
        <span>
          <LinkButton
            href={`/reservations/${stay.bookingId}/deposit`}
            size="sm"
            data-testid="settle-deposit"
          >
            {say("deposit.settle")}
          </LinkButton>
        </span>
      ) : null}
    </section>
  );
}
