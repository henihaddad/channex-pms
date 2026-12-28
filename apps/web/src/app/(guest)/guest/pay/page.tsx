import type React from "react";
import { redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { asSystem } from "@pms/db";
import { guestMoneyView, type DepositView, type GuestMoneyView } from "@pms/jobs";
import { engineDeps, orgBrand } from "@/server/booking-engine";
import { refusalWords } from "@/server/guest-pay";
import { currentGuest } from "@/server/guest-session";
import { dayInText, dotted, exactMoney } from "@/lib/format";
import { listWords } from "@/lib/nights";
import Link from "@/components/link";
import { Brand, SiteFooter, SiteHeader, SiteMain } from "@/components/site";
import { Alert, ConfirmSubmit } from "@/components/ui";
import { stayRange } from "../../../(book)/book/labels";
import { PayLines } from "../money";
import { forgetCardAction } from "./pay.actions";
import { PayForm, type PayOption } from "./pay-form";

export async function generateMetadata() {
  const t = await getTranslations("guest.pay");
  return { title: t("title") };
}

type PayT = Awaited<ReturnType<typeof getTranslations<"guest.pay">>>;

function Panel({ title, children, ...rest }: React.ComponentProps<"section">) {
  return (
    <section
      className="flex flex-col gap-3.5 rounded-2xl border border-border bg-surface p-5"
      {...rest}
    >
      <h2 className="text-[17px] font-semibold text-foreground">{title}</h2>
      {children}
    </section>
  );
}

/** What can be paid now: what is due, or everything; nothing at all when it is settled. */
function optionsOf(m: GuestMoneyView, t: PayT, cash: (n: number) => string, what: string) {
  const all = m.balance.kind === "due" ? m.balance.dueMinor : 0;
  const now = Math.min(m.owed.nowMinor, all);
  const rest: PayOption = { what: "all", label: t("optionAll"), amount: cash(all), keepCard: null };
  if (all <= 0) return [];
  if (now <= 0) return [rest];
  const due: PayOption = {
    what: "now",
    label: t("optionNow"),
    amount: cash(now),
    keepCard: m.online?.canKeep && !m.card && what ? t("keepCard", { what }) : null,
  };
  return now < all ? [due, rest] : [{ ...due, keepCard: null }];
}

/** Where the money stands, in one sentence above the form. */
function standing(m: GuestMoneyView, t: PayT, cash: (n: number) => string, locale: string) {
  if (m.balance.kind === "ota") return t("elsewhere");
  if (m.balance.kind !== "due") return m.stay.cancelled ? null : t("allPaid");
  if (m.owed.nowMinor > 0) return null;
  if (m.askedEarly)
    return t("askedOn", {
      amount: cash(m.balance.dueMinor),
      date: dayInText(m.askedEarly.on, locale),
    });
  const next = m.owed.lines.find((l) => l.openMinor > 0);
  const values = next && {
    amount: cash(next.openMinor),
    date: dayInText(next.dueOn, locale),
    card: m.card?.label ?? "",
  };
  return [
    t("nothingToday"),
    values ? t(m.card ? "nextFromCard" : "nextOn", values) : null,
    m.owed.onArrivalMinor > 0 ? t("restOnArrival", { amount: cash(m.owed.onArrivalMinor) }) : null,
  ]
    .filter(Boolean)
    .join(" ");
}

/** Their bank said no to the card we keep: why, and what happens next. Null when it did not. */
async function refusedWords(m: GuestMoneyView, t: PayT, locale: string) {
  if (!m.card?.refused) return null;
  const { label, refused, charge } = m.card;
  return [
    t("refused", { card: label, date: dayInText(refused.on, locale) }),
    await refusalWords(refused.reason),
    charge
      ? t("refusedAgain", {
          when: charge.on <= m.today ? "today" : "later",
          date: dayInText(charge.on, locale),
        })
      : t("refusedOver"),
  ].join(" ");
}

/** The deposit in one sentence: what will happen to it, or what has become of it. */
function depositWords(d: DepositView, t: PayT, cash: (n: number) => string, locale: string) {
  const amount = cash(d.amountMinor);
  const date = dayInText(d.returnOn, locale);
  if (d.state === "asked")
    return d.willBe === null
      ? t("deposit.askHand", { amount })
      : t(d.willBe === "hold" ? "deposit.askHold" : "deposit.askCharge", { amount, date });
  if (d.state === "held")
    return d.how === "cash"
      ? t("deposit.heldCash", { amount })
      : t(d.how === "hold" ? "deposit.heldHold" : "deposit.heldCharge", { amount, date });
  if (d.state === "settling") return t("deposit.settling", { amount });
  if (d.state === "returned") return t("deposit.returned", { amount });
  if (d.state === "kept")
    return t("deposit.kept", { amount: cash(d.keptMinor), reason: d.reason ?? "" });
  if (d.state === "part_kept")
    return t("deposit.partKept", {
      amount: cash(d.keptMinor),
      reason: d.reason ?? "",
      back: cash(d.amountMinor - d.keptMinor),
    });
  // not needed after all, or never left before they went home
  return null;
}

/**
 * Where the guest pays (spec 10 §10.4d; persona: the guest before arrival): what is due and when,
 * a card for what is due now or for all of it, the deposit, the card we keep with a way to take it
 * back, the host's own words on other ways to pay, and what has come in so far. Every message about
 * money leads here.
 */
export default async function GuestPayPage({
  searchParams,
}: {
  searchParams: Promise<{ for?: string; attempt?: string }>;
}) {
  const [guest, sp] = await Promise.all([currentGuest(), searchParams]);
  if (!guest) redirect("/guest");
  const deps = await engineDeps();
  const [t, tg, tb, locale, org, m] = await Promise.all([
    getTranslations("guest.pay"),
    getTranslations("guest"),
    getTranslations("book"),
    getLocale(),
    orgBrand(guest.orgId),
    asSystem(deps.db, guest.orgId, (tx) => guestMoneyView(deps, tx, guest.orgId, guest.bookingId)),
  ]);
  if (!m) redirect("/guest?error=invalid");
  const cash = (minor: number) => exactMoney(minor, m.currency, locale);
  const part = (amountMinor: number, on: string) =>
    tb("payPart", { amount: cash(amountMinor), date: dayInText(on, locale) });
  const later = m.owed.lines
    .filter((l) => l.openMinor > 0 && l.state === "later")
    .map((l) => part(l.openMinor, l.dueOn));
  // "€350.00 on Sat 3 Jan and €100.00 on Mon 5 Jan": what a kept card still pays by itself
  const byItself = listWords(
    [...(m.card?.charge ? [part(m.card.charge.amountMinor, m.card.charge.on)] : []), ...later],
    locale,
  );
  const options = optionsOf(m, t, cash, listWords(later, locale));
  const sentence = standing(m, t, cash, locale);
  const refused = await refusedWords(m, t, locale);
  const d = m.deposit;
  const aboutDeposit =
    d && !(m.stay.cancelled && d.state === "asked") ? depositWords(d, t, cash, locale) : null;
  const canLeave = d?.state === "asked" && d.willBe !== null && d.open;
  const back = sp.attempt && sp.for === "deposit" ? "deposit" : sp.attempt ? "stay" : null;
  const form = {
    checkout: m.online?.checkout ?? ("fields" as const),
    publishableKey: process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY ?? null,
  };
  const labels = {
    choose: t("choose"),
    pay: t("pay", { amount: "{amount}" }),
    paying: t("paying"),
    hosted: t("hosted"),
    card: tb("cardToken"),
    cardError: tb("cardError"),
    cardSafe: tb("cardSafe"),
    checking: tb("checkingPayment"),
    paid: t("paidNow", { amount: "{amount}" }),
    declined: tb("declined", { reason: "{reason}" }),
    waiting: t("waiting"),
    lookAgain: t("lookAgain"),
    nothing: t("nothing"),
    problem: t("problem"),
    bankCheck: tb("requiresAction"),
    bankCheckDone: tb("completeVerification"),
    notFinished: t("notFinished"),
    goOn: tb("continueToPayment"),
  };
  return (
    <>
      <SiteHeader brand={<Brand name={org.name} />}>
        <Link href="/guest" className="text-[13px] font-semibold text-accent hover:underline">
          <span aria-hidden="true" className="inline-block rtl:-scale-x-100">
            ←
          </span>{" "}
          {t("back")}
        </Link>
      </SiteHeader>
      <SiteMain id="main" className="flex max-w-[640px] flex-col gap-4 pt-6 pb-12 sm:pt-8">
        <div className="flex flex-col gap-1">
          <h1 className="font-display text-[28px] leading-tight font-extrabold tracking-[-0.025em] text-foreground sm:text-[34px]">
            {t("title")}
          </h1>
          <p className="text-sm text-muted">
            {dotted(
              locale,
              m.stay.place,
              stayRange(m.stay.arrival, m.stay.departure, locale),
              m.stay.reference,
            )}
          </p>
        </div>

        <Panel title={t("plan")} data-testid="pay-plan">
          {m.balance.kind === "ota" ? null : <PayLines money={m} />}
          {refused ? (
            <Alert tone="warning" live={false} data-testid="card-refused">
              {refused}
            </Alert>
          ) : null}
          {sentence ? <p className="text-sm text-muted">{sentence}</p> : null}
          {m.online ? (
            <PayForm
              purpose="stay"
              options={options}
              early={m.owed.nowMinor > 0 || m.askedEarly ? null : t("early")}
              returning={back === "stay" ? sp.attempt! : null}
              labels={labels}
              {...form}
            />
          ) : options.length > 0 && !m.howToPay ? (
            <p className="text-sm">{t("noCard")}</p>
          ) : null}
        </Panel>

        {options.length > 0 && m.howToPay ? (
          <Panel title={tb("howToPay")} data-testid="how-to-pay">
            <p className="as-written text-sm whitespace-pre-line">{m.howToPay}</p>
          </Panel>
        ) : null}

        {d && aboutDeposit ? (
          <Panel title={t("deposit.title")} data-testid="deposit" data-state={d.state}>
            <p className="text-sm">
              {aboutDeposit}
              {d.state === "asked" && d.willBe !== null && !d.open
                ? ` ${t("deposit.early", { date: dayInText(d.opensOn, locale) })}`
                : null}
            </p>
            {m.online ? (
              <PayForm
                purpose="deposit"
                options={
                  canLeave
                    ? [
                        {
                          what: "all",
                          label: t("deposit.title"),
                          amount: cash(d.amountMinor),
                          keepCard: null,
                        },
                      ]
                    : []
                }
                returning={back === "deposit" ? sp.attempt! : null}
                labels={{
                  ...labels,
                  pay: t("deposit.leave", { amount: "{amount}" }),
                  paid: t((d.how ?? d.willBe) === "hold" ? "heldNow" : "leftNow", {
                    amount: "{amount}",
                  }),
                }}
                {...form}
              />
            ) : null}
          </Panel>
        ) : null}

        {m.card ? (
          <Panel title={t("kept.title")} data-testid="kept-card">
            <p className="text-sm">
              {byItself
                ? t("kept.pays", { card: m.card.label, what: byItself })
                : t(m.owed.nowMinor > 0 ? "kept.idle" : "kept.guarantee", { card: m.card.label })}
            </p>
            <form action={forgetCardAction}>
              <ConfirmSubmit
                variant="secondary"
                confirmVariant="danger"
                title={t("kept.removeTitle")}
                body={t("kept.removeBody")}
                confirmLabel={t("kept.remove")}
                cancelLabel={t("kept.keep")}
                testId="forget-card"
              >
                {t("kept.remove")}
              </ConfirmSubmit>
            </form>
          </Panel>
        ) : null}

        {m.moves.length > 0 ? (
          <Panel title={t("moves.title")} data-testid="pay-moves">
            <ul className="flex flex-col gap-2 text-sm">
              {m.moves.map((x) => (
                <li key={x.id} className="flex justify-between gap-4" data-state={x.state}>
                  <span>
                    {dayInText(x.on, locale)} · {t(`moves.${x.method}`)}
                    {x.amountMinor < 0 ? (
                      <span className="text-muted">
                        {" "}
                        · {t(x.state === "sending" ? "moves.sending" : "moves.given")}
                      </span>
                    ) : null}
                  </span>
                  <span className="tabular-nums">{cash(x.amountMinor)}</span>
                </li>
              ))}
            </ul>
          </Panel>
        ) : null}
      </SiteMain>
      <SiteFooter
        left={<span>© {org.name}</span>}
        right={
          <span>
            {tg("poweredBy")} <strong className="font-semibold text-accent">OTAbridge</strong>
          </span>
        }
      />
    </>
  );
}
