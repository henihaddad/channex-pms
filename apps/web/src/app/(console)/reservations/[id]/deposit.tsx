"use client";

import { useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { DEPOSIT_DAYS, mayHaveGone, planDeposit } from "@pms/core";
import { Button, Choices, DateInput, Description, Dialog, Input, Label } from "@/components/ui";
import { parsePrice } from "@/components/calendar-price";
import { SeeToIt } from "@/components/money-back";
import { dateThere, day, dayMonth, moment, oneStop } from "@/lib/format";
import { whyNotBack } from "@/lib/refund-words";
import { ourTurn } from "@/lib/turn-words";
import type { BookingMoney, Stuck } from "@/server/booking-money";
import {
  askDepositAction,
  askDepositNowAction,
  depositByHandAction,
  depositFromCardAction,
  depositLinkAction,
  moveReturnAction,
  settleDepositAction,
  waiveDepositAction,
} from "../deposit.actions";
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

type Shown = NonNullable<BookingMoney["deposit"]>;

export interface DepositProps {
  bookingId: string;
  propertyId: string;
  /** How the guest is called. */
  guest: string;
  stay: { arrival: string; departure: string };
  money: Pick<
    BookingMoney,
    | "currency"
    | "today"
    | "timezone"
    | "deposit"
    | "mayAskDeposit"
    | "stuck"
    | "card"
    | "underWay"
    | "online"
    | "asks"
    | "reach"
    | "can"
  >;
}

type Open = { do: "ask" | "byHand" | "card" | "settle" } | { do: "link"; url: string } | null;

/**
 * The damage deposit of one reservation (spec 08 §8.9b): how it stands, what happens next by itself,
 * and what somebody can do about it. It stands below the payments and never among them, because it
 * is the guest's money until something of it is kept.
 */
export function Deposit(p: DepositProps) {
  const t = useTranslations("reservations.deposit");
  const tp = useTranslations("reservations.pay");
  const { money: m } = p;
  const d = m.deposit;
  const [open, setOpen] = useState<Open>(null);
  const hands = useMoneyHands({ ...p, currency: m.currency });
  const { amount, form, pending } = hands;
  // one that nobody waits for since the stay is off is no news
  const shown = d && !(d.state === "waived" && d.settledBy === null) ? d : null;
  const mayAsk = m.mayAskDeposit && m.can.bill;
  if (!shown && !mayAsk) return null;
  const asked = shown?.state === "asked" ? shown : null;
  const id: Record<string, string> = shown ? { id: shown.id } : {};
  const busy = shown ? m.underWay[shown.id] !== undefined : false;
  const stuck = m.stuck.find((s) => s.id === shown?.id);
  const small = { size: "sm", disabled: pending } as const;
  return (
    <section
      aria-label={t("title")}
      className="flex flex-col gap-3 border-t border-border pt-4"
      data-testid="deposit"
      data-state={shown?.state ?? "none"}
    >
      {shown ? (
        <>
          <h3 className="text-sm font-bold">{t("title")}</h3>
          <div className="flex flex-col gap-2 text-sm">
            <Standing d={shown} {...p} amount={amount} stuck={stuck} />
            {asked && m.can.bill ? (
              <Actions>
                {asked.open && m.asks && canWrite(m.reach) && !busy ? (
                  <Button
                    {...small}
                    variant="secondary"
                    data-testid="write-deposit"
                    onClick={() =>
                      hands.press(
                        () => askDepositNowAction(form(id)),
                        tp("sentTo", { name: p.guest }),
                      )
                    }
                  >
                    {asked.asks > 0 ? tp("writeAgain") : tp("write")}
                  </Button>
                ) : null}
                {/* so far ahead a bank would not keep it blocked: then the card waits for its day */}
                {m.online && m.card && m.can.take && !busy && asked.fromCard === asked.how ? (
                  <Button
                    {...small}
                    variant="secondary"
                    data-testid="deposit-card"
                    onClick={() => setOpen({ do: "card" })}
                  >
                    {t(`fromCard.${asked.fromCard}`)}
                  </Button>
                ) : null}
                <Button
                  {...small}
                  variant="secondary"
                  data-testid="deposit-by-hand"
                  onClick={() => setOpen({ do: "byHand" })}
                >
                  {t("byHand")}
                </Button>
                {m.online ? (
                  <Button
                    {...small}
                    variant="ghost"
                    data-testid="deposit-link"
                    onClick={() =>
                      hands.copy(
                        () => depositLinkAction(form(id)),
                        (url) => setOpen({ do: "link", url }),
                      )
                    }
                  >
                    {tp("copyLink")}
                  </Button>
                ) : null}
                <Button
                  {...small}
                  variant="ghost"
                  data-testid="deposit-change"
                  onClick={() => setOpen({ do: "ask" })}
                >
                  {t("change")}
                </Button>
                <Button
                  {...small}
                  variant="ghost"
                  data-testid="deposit-waive"
                  onClick={() =>
                    hands.press(
                      () => waiveDepositAction(form(id)),
                      t("notNeededDone", { name: p.guest }),
                    )
                  }
                >
                  {t("notNeeded")}
                </Button>
              </Actions>
            ) : null}
            {shown.state === "held" && m.can.giveBack ? (
              <Actions>
                <Button
                  size="sm"
                  variant={m.today >= p.stay.departure ? "primary" : "secondary"}
                  data-testid="deposit-settle"
                  onClick={() => setOpen({ do: "settle" })}
                >
                  {t("settle")}
                </Button>
              </Actions>
            ) : null}
            {stuck && m.can.giveBack ? <SeeToIt m={stuck} hands={hands} /> : null}
          </div>
        </>
      ) : null}
      {mayAsk ? (
        <Button
          size="sm"
          variant="secondary"
          className="self-start"
          data-testid="ask-deposit"
          onClick={() => setOpen({ do: "ask" })}
        >
          {t(shown?.state === "waived" ? "afterAll" : "ask")}
        </Button>
      ) : null}
      <DepositDialog
        {...p}
        open={open}
        currency={m.currency}
        amount={amount}
        form={(extra) => form({ ...id, ...extra })}
        withPassword={hands.withPassword}
        onClose={() => setOpen(null)}
        onDone={(text) => {
          setOpen(null);
          hands.show({ text });
        }}
      />
      {hands.around}
    </section>
  );
}

/** How the deposit stands, and what happens next. */
function Standing({
  d,
  guest,
  money: m,
  amount,
  stuck,
}: DepositProps & { d: Shown; amount: (minor: number) => string; stuck: Stuck | undefined }) {
  const t = useTranslations("reservations.deposit");
  const say = useTranslations("alertsPage.text.refund_refused");
  const tr = useTranslations("reservations");
  const locale = useLocale();
  const on = (iso: string | null) => (iso ? dayMonth(dateThere(iso, m.timezone), locale) : null);
  const list = (...parts: Array<string | null>) => parts.filter(Boolean).join(" · ");
  const row = (
    dot: "in" | "held" | "back" | "open" | "late",
    title: string,
    sub: ReactNode,
    minor = d.amountMinor,
  ) => <Row dot={dot} title={title} sub={sub} amount={amount(minor)} />;
  switch (d.state) {
    case "asked":
      return row(d.refused ? "late" : "open", t("asked"), <Next d={d} guest={guest} money={m} />);
    case "held": {
      const short = d.holdsUntil !== null && d.holdsUntil < d.returnOn;
      return row(
        "held",
        t(`held.${d.how}`, { method: tr(`folio.methods.${d.method ?? "cash"}`) }),
        <>
          {list(
            on(d.heldAt),
            d.how === "hand" ? t("handBack") : t("goesBack", { date: day(d.returnOn, locale) }),
          )}
          {short ? (
            <span className="block font-semibold text-danger">
              {oneStop(t("bankUntil", { date: day(d.holdsUntil!, locale) }))}
            </span>
          ) : null}
        </>,
      );
    }
    case "settling":
      return stuck
        ? row(
            "late",
            tr(mayHaveGone(stuck.why) ? "refund.unsure" : "refund.notBack"),
            <span className="font-semibold text-danger">
              {whyNotBack(say, stuck.why, stuck.again)}
            </span>,
            stuck.amountMinor,
          )
        : row("held", t("settling"), t("settlingHint"));
    case "returned":
      return row("back", t("returned"), on(d.settledAt));
    case "kept":
      return row("in", t("keptAll"), list(on(d.settledAt), d.reason));
    case "part_kept":
      return row(
        "in",
        t("keptSome", {
          kept: amount(d.keptMinor),
          back: amount(d.amountMinor - d.keptMinor),
        }),
        list(on(d.settledAt), d.reason),
      );
    case "lapsed":
      return row(
        "late",
        t("lapsed"),
        list(on(d.settledAt), t("lapsedHint", { amount: amount(d.damageMinor) })),
      );
    case "waived":
      return row("open", t("waived"), on(d.settledAt));
  }
}

/** What happens next about a deposit nobody has left yet, by itself or not. */
function Next({ d, guest, money: m }: Pick<DepositProps, "guest" | "money"> & { d: Shown }) {
  const t = useTranslations("reservations.deposit");
  const tp = useTranslations("reservations.pay");
  const say = useTranslations("whoseTurn");
  const locale = useLocale();
  const since = m.underWay[d.id];
  const facts = {
    name: guest,
    card: m.card?.name ?? tp("cardOnFile"),
    date: dayMonth(d.opensOn, locale),
  };
  const today = d.open ? "Today" : "";
  const askedOn = () => ({
    n: d.asks,
    date: dayMonth(dateThere(d.askedAt!, m.timezone), locale),
  });
  const next = () => {
    if (since) return tp("underWay", { when: moment(since, locale, m.timezone) });
    if (d.next === "card") return t(`next.card.${d.how}${today}`, facts);
    if (d.next === "ask")
      return d.asks > 0 ? t("next.askAgain", askedOn()) : t(`next.ask${today}`, facts);
    const soFar = d.asks > 0 ? tp("askedOn", askedOn()) : d.open ? null : t("next.from", facts);
    // a message that never got through asks nobody again: somebody here has to
    const stops =
      d.quiet === "undelivered"
        ? ourTurn(say, d.quiet, d.asks)
        : d.quiet
          ? say("nobody", { why: say(`why.${d.quiet}`) })
          : d.asks > 0
            ? null
            : t("next.nobody");
    return [soFar, stops].filter(Boolean).join(" · ");
  };
  return (
    <>
      {d.refused ? (
        <span className="font-semibold text-danger">
          {tp("refused", { reason: tp(`refusal.${d.refused}`) })} ·{" "}
        </span>
      ) : null}
      {next()}
      <span className="block">{t(m.online ? `how.${d.how}` : "how.offline")}</span>
    </>
  );
}

// ---- the dialogs --------------------------------------------------------------------------------------

type FormProps = DepositProps &
  MoneyHands & { amount: (minor: number) => string; onDone: (text: string) => void };

function DepositDialog({ open, ...p }: FormProps & { open: Open }) {
  const t = useTranslations("reservations.deposit");
  const tp = useTranslations("reservations.pay");
  const d = p.money.deposit;
  const amount = d ? p.amount(d.amountMinor) : "";
  const asked = d?.state === "asked";
  const words = (): [string, string | null] => {
    if (open?.do === "ask")
      return [asked ? t("changeTitle") : t("askTitle", { name: p.guest }), t("askHint")];
    if (open?.do === "byHand") return [t("byHandTitle"), t("byHandHint")];
    if (open?.do === "card" && d)
      return [
        t(`cardTitle.${d.fromCard}`, { amount, card: p.money.card?.name ?? tp("cardOnFile") }),
        t(`cardHint.${d.fromCard}`, { name: p.guest }),
      ];
    if (open?.do === "settle") return [t("settleTitle", { name: p.guest }), null];
    return [tp("linkTitle"), tp("linkHint")];
  };
  const [title, description] = words();
  return (
    <Dialog
      open={open !== null}
      onClose={p.onClose}
      title={title}
      description={description}
      testId="deposit-dialog"
    >
      {open?.do === "ask" ? <AskForm {...p} /> : null}
      {open?.do === "byHand" ? <ByHandForm {...p} /> : null}
      {open?.do === "card" && d ? (
        <MoneyForm
          p={p}
          action={depositFromCardAction}
          submit={t(`fromCard.${d.fromCard}`)}
          onOk={() => p.onDone(t("cardDone"))}
        />
      ) : null}
      {open?.do === "settle" && d ? <SettleForm {...p} d={d} /> : null}
      {open?.do === "link" ? <LinkBox url={open.url} onClose={p.onClose} /> : null}
    </Dialog>
  );
}

function DaysField({
  name,
  label,
  value,
  onType,
  most,
}: {
  name: string;
  label: string;
  value: string;
  onType: (value: string) => void;
  most: number;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={`deposit-${name}`}>{label}</Label>
      <Input
        id={`deposit-${name}`}
        name={name}
        type="number"
        required
        min={0}
        max={most}
        step={1}
        value={value}
        onChange={(e) => onType(e.target.value)}
        className="w-28"
        data-testid={`deposit-${name}`}
      />
    </div>
  );
}

function AskForm(p: FormProps) {
  const t = useTranslations("reservations.deposit");
  const locale = useLocale();
  const { deposit: was, today } = p.money;
  const [opens, setOpens] = useState(String(was?.opensDaysBefore ?? DEPOSIT_DAYS.opensDaysBefore));
  const [returns, setReturns] = useState(
    String(was?.returnDaysAfter ?? DEPOSIT_DAYS.returnDaysAfter),
  );
  const plan = planDeposit({
    terms: { opensDaysBefore: Number(opens) || 0, returnDaysAfter: Number(returns) || 0 },
    ...p.stay,
    today,
    canHold: false,
    keptCard: false,
  });
  const asked = was?.state === "asked";
  return (
    <MoneyForm
      p={p}
      action={askDepositAction}
      submit={t(asked ? "changeSave" : "askSave")}
      onOk={() => p.onDone(t(asked ? "changeDone" : "askDone"))}
    >
      <AmountField p={p} minor={was?.amountMinor ?? 0} />
      <div className="flex flex-wrap gap-4">
        <DaysField name="opens" label={t("opens")} value={opens} onType={setOpens} most={365} />
        <DaysField
          name="returns"
          label={t("returns")}
          value={returns}
          onType={setReturns}
          most={60}
        />
      </div>
      <Description>
        {oneStop(
          t(plan.open ? "daysNow" : "days", {
            name: p.guest,
            from: day(plan.opensOn, locale),
            back: day(plan.returnOn, locale),
          }),
        )}
      </Description>
    </MoneyForm>
  );
}

function ByHandForm(p: FormProps) {
  const t = useTranslations("reservations.deposit");
  return (
    <MoneyForm
      p={p}
      action={depositByHandAction}
      submit={t("byHandSave")}
      onOk={() => p.onDone(t("byHandDone"))}
    >
      <HandedOver />
    </MoneyForm>
  );
}

/**
 * What becomes of a deposit, said in full before it is done: the bank hears one answer only. Whoever
 * is still waiting for a price from the plumber lets it stay.
 */
function SettleForm({ d, ...p }: FormProps & { d: Shown }) {
  const t = useTranslations("reservations.deposit");
  const locale = useLocale();
  const [what, setWhat] = useState<"none" | "some" | "wait">("none");
  const [typed, setTyped] = useState("");
  const [until, setUntil] = useState(d.returnOn);
  const damageMinor = what === "some" ? (parsePrice(typed, p.currency) ?? 0) : 0;
  const kept = Math.min(damageMinor, d.amountMinor);
  const back = d.amountMinor - kept;
  const open = what === "some" && kept === 0;
  const effects = [
    ...(kept > 0 ? [t("effect.kept", { amount: p.amount(kept) })] : []),
    ...(back > 0 && !open ? [t(`effect.back.${d.how}`, { amount: p.amount(back) })] : []),
    ...(damageMinor > d.amountMinor
      ? [t("effect.more", { amount: p.amount(damageMinor - d.amountMinor) })]
      : []),
    ...(kept > 0 && canWrite(p.money.reach) ? [t("effect.told", { name: p.guest })] : []),
  ];
  const submit = () => {
    if (what === "wait") return t("waitSave");
    if (open) return t("settleOpen");
    return kept > 0
      ? t("keepSome", { amount: p.amount(kept) })
      : t("giveAll", { amount: p.amount(back) });
  };
  return (
    <MoneyForm
      p={p}
      action={what === "wait" ? moveReturnAction : settleDepositAction}
      extra={{ keep: what }}
      submit={submit()}
      onOk={() =>
        p.onDone(what === "wait" ? t("waits", { date: day(until, locale) }) : t("settled"))
      }
    >
      <Choices
        label={t("question")}
        value={what}
        onChange={setWhat}
        testId="deposit-what"
        options={[
          { value: "none" as const, label: t("all") },
          { value: "some" as const, label: t("some"), hint: t("someHint") },
          ...(d.how === "hand"
            ? []
            : [{ value: "wait" as const, label: t("wait"), hint: t("waitHint") }]),
        ]}
      />
      {what === "some" ? (
        <>
          <AmountField
            p={p}
            minor={0}
            label={t("damage", { currency: p.currency })}
            onType={setTyped}
          />
          <Line name="reason" label={t("why")} hint={t("whyHint", { name: p.guest })} required />
        </>
      ) : null}
      {what === "wait" ? (
        <DateInput
          name="until"
          label={t("until")}
          defaultValue={until}
          onChange={setUntil}
          min={p.money.today}
          {...(d.holdsUntil ? { max: d.holdsUntil } : {})}
          className="w-44"
        />
      ) : null}
      {effects.length > 0 && what !== "wait" ? (
        <ul className="flex flex-col gap-1 text-sm text-muted" data-testid="deposit-effects">
          {effects.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      ) : null}
    </MoneyForm>
  );
}
