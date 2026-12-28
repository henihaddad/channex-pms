import type { ReactNode } from "react";
import { getLocale, getTranslations } from "next-intl/server";
import type { MoneyQueue } from "@pms/jobs";
import Link from "@/components/link";
import { Card, cn, LinkButton, SectionTitle } from "@/components/ui";
import { dayMonth, dotted, exactMoney } from "@/lib/format";
import { listWords } from "@/lib/nights";

interface Row {
  id: string;
  who: string;
  what: string;
  /** What happens next, when it is worth saying; `turn` when it is a person's to do. */
  next?: { text: string; turn: boolean };
  minor: number;
  currency: string;
  to: string;
}
interface Waiting {
  key: string;
  testId: string;
  /** Where the whole list is, when it does not fit here. */
  all: string;
  rows: Row[];
  /** How many there are, when there are more than the rows read for this page. */
  inAll?: number;
}

/** Rows of one list on this page; the rest are one press away. */
const SHOWN = 5;

function List({ rows, testId, locale }: { rows: Row[]; testId: string; locale: string }) {
  return (
    <ul className="flex flex-col" data-testid={testId}>
      {rows.slice(0, SHOWN).map((r) => (
        <li key={r.id} className="border-b border-border last:border-b-0">
          <Link
            href={r.to}
            className="-mx-2 flex items-start justify-between gap-4 rounded-control px-2 py-2.5 hover:bg-surface-secondary"
          >
            <span className="min-w-0">
              <span className="truncate-name block text-sm font-semibold text-foreground">
                {r.who}
              </span>
              <span className="block truncate text-xs text-muted">{r.what}</span>
              {r.next ? (
                <span
                  className={cn(
                    "block text-xs",
                    r.next.turn ? "font-semibold text-warning" : "text-muted",
                  )}
                >
                  {r.next.text}
                </span>
              ) : null}
            </span>
            <span className="shrink-0 text-sm font-semibold tabular-nums">
              {exactMoney(r.minor, r.currency, locale)}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/**
 * What money needs from a person today (spec 11 §11.6; persona: bookkeeper, host): only the lists
 * with something in them, and one sentence that names the ones without, so that an empty page still
 * says what was looked at. Guests who should have paid are all here: whose turn it is comes first,
 * and what happens by itself says when.
 */
export async function WaitingOnYou({ queue: q, today }: { queue: MoneyQueue; today: string }) {
  const [t, locale] = await Promise.all([getTranslations("financials"), getLocale()]);
  const month = (period: string) =>
    new Intl.DateTimeFormat(locale === "en" ? "en-GB" : locale, {
      month: "long",
      timeZone: "UTC",
    }).format(new Date(`${period}-01T00:00:00Z`));
  const stay = (id: string) => `/reservations/${id}#money`;
  const nextStep = (g: MoneyQueue["guestsOwing"]["rows"][number]): Row["next"] => {
    if (g.next === "person")
      return { text: g.asks > 0 ? t("next.asked", { n: g.asks }) : t("next.person"), turn: true };
    const text =
      g.nextOn && g.nextOn > today
        ? t(`next.${g.next}`, { day: dayMonth(g.nextOn, locale) })
        : t(`next.today.${g.next}`);
    return { text, turn: false };
  };
  const statement = (s: MoneyQueue["statementsToSend"][number]): Row => ({
    id: s.id,
    who: s.owner,
    what: dotted(locale, s.property, month(s.period)),
    minor: s.netMinor,
    currency: s.currency,
    to: `/owners/statements/${s.id}`,
  });
  const lists: Waiting[] = [
    {
      key: "owing",
      testId: "balance-due",
      all: "/reservations?view=payment_action_needed",
      inAll: q.guestsOwing.total,
      rows: q.guestsOwing.rows.map((g) => ({
        id: g.bookingId,
        who: g.guest ?? g.reference,
        what: dotted(locale, g.property, g.since && t("since", { day: dayMonth(g.since, locale) })),
        next: nextStep(g)!,
        minor: g.amountMinor,
        currency: g.currency,
        to: stay(g.bookingId),
      })),
    },
    {
      key: "toGiveBack",
      testId: "to-give-back",
      all: "/reservations?view=payment_action_needed",
      inAll: q.toGiveBack.total,
      rows: q.toGiveBack.rows.map((g) => ({
        id: `${g.bookingId}:${g.why}`,
        who: g.guest ?? g.reference,
        what: dotted(
          locale,
          g.property,
          g.why === "paid_too_much" ? null : t(`giveBackWhy.${g.why}`),
        ),
        minor: g.amountMinor,
        currency: g.currency,
        to: stay(g.bookingId),
      })),
    },
    {
      key: "statementsToApprove",
      testId: "statements-to-approve",
      all: "/owners/statements",
      rows: q.statementsToApprove.map(statement),
    },
    {
      key: "statementsToSend",
      testId: "statements-to-send",
      all: "/owners/statements",
      rows: q.statementsToSend.map(statement),
    },
    {
      key: "payoutsToRecord",
      testId: "payouts-to-record",
      all: "/owners/payouts",
      rows: q.payoutsToRecord.map((p) => ({
        id: p.id,
        who: p.owner,
        what: t(`payoutState.${p.state}`),
        minor: p.amountMinor,
        currency: p.currency,
        to: "/owners/payouts",
      })),
    },
    {
      key: "expensesToApprove",
      testId: "expenses-to-approve",
      all: "/owners/expenses",
      rows: q.expensesToApprove.map((e) => ({
        id: e.id,
        who: e.description,
        what: e.property,
        minor: e.amountMinor,
        currency: e.currency,
        to: "/owners/expenses",
      })),
    },
  ];
  const full = lists.filter((l) => l.rows.length > 0);
  const none = lists.filter((l) => l.rows.length === 0).map((l) => t(`none.${l.key}`));
  const more = (l: Waiting): { actions?: ReactNode } =>
    l.rows.length > SHOWN
      ? {
          actions: (
            <LinkButton href={l.all} variant="secondary" size="sm">
              {t("seeAllN", { n: l.inAll ?? l.rows.length })}
            </LinkButton>
          ),
        }
      : {};
  return (
    <section
      className="flex scroll-mt-6 flex-col gap-4"
      id="guests-owe"
      data-testid="money-waiting"
    >
      <SectionTitle>{t(full.length > 0 ? "waiting" : "calm")}</SectionTitle>
      {full.length > 0 ? (
        <div className="columns-1 gap-5 lg:columns-2">
          {full.map((l) => (
            <Card
              key={l.key}
              title={t(l.key)}
              description={t(`${l.key}Hint`)}
              className="mb-5 break-inside-avoid"
              {...more(l)}
            >
              <List rows={l.rows} testId={l.testId} locale={locale} />
            </Card>
          ))}
        </div>
      ) : null}
      {none.length > 0 ? (
        <p className="text-sm text-muted" data-testid="money-calm">
          {t("noneWaiting", { what: listWords(none, locale) })}
        </p>
      ) : null}
    </section>
  );
}
