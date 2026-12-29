import { getLocale, getTranslations } from "next-intl/server";
import type { GuestsOwing, MoneyQueue } from "@pms/jobs";
import { ClientMessages } from "@/components/client-messages";
import { Card, cn, LinkButton, SectionTitle } from "@/components/ui";
import { day, dayMonth, exactMoney, listed, monthLong } from "@/lib/format";
import { ourTurn } from "@/lib/turn-words";
import type { GiveBackRow } from "@/server/booking-money";
import { GiveBack } from "./give-back";
import { WaitingRow } from "./waiting-row";

/** What the list of money to give back says, and the dialogs behind its buttons. */
const GIVE_BACK_WORDS = [
  "financials.giveBack",
  "alertsPage.text.refund_refused",
  "reservations.refund",
  "reservations.pay",
  "reservations.folio",
];

/** Lines of one list here; the rest are one press away. */
const SHOWN = 5;
const STACK = "flex min-w-0 flex-col gap-5";
type Line = { id: string } & Parameters<typeof WaitingRow>[0];

/** One list as a card, with the way to all of it when there is more than fits here. */
function List({
  title,
  hint,
  testId,
  lines,
  all,
}: {
  title: string;
  hint: string;
  testId: string;
  lines: Line[];
  all: { href: string; label: string } | null;
}) {
  return (
    <Card
      title={title}
      description={hint}
      actions={
        all ? (
          <LinkButton href={all.href} variant="secondary" size="sm">
            {all.label}
          </LinkButton>
        ) : null
      }
    >
      <ul className="flex flex-col" data-testid={testId}>
        {lines.slice(0, SHOWN).map(({ id, ...line }) => (
          <WaitingRow key={id} {...line} />
        ))}
      </ul>
    </Card>
  );
}

/**
 * What money needs from somebody today (spec 11 §11.5b; persona: bookkeeper, host). Only the lists
 * with something in them stand here, and one sentence names the rest, so that a quiet page still
 * says what was looked at.
 */
export async function WaitingOnYou({
  owing,
  giveBack,
  queue: q,
  today,
}: {
  owing: GuestsOwing;
  giveBack: GiveBackRow[];
  queue: MoneyQueue;
  today: string;
}) {
  const [t, pay, say, locale] = await Promise.all([
    getTranslations("financials"),
    getTranslations("reservations.pay"),
    getTranslations("whoseTurn"),
    getLocale(),
  ]);
  const nextOf = (g: GuestsOwing["rows"][number]): Line["next"] => {
    const refused = g.refused ? pay("refused", { reason: pay(`refusal.${g.refused}`) }) : null;
    const now = g.on !== null && g.on <= today;
    const step = g.why
      ? ourTurn(say, g.why, g.asks)
      : g.on === null
        ? t("owing.next.wait")
        : t(`owing.next.${g.turn}${now ? "Today" : ""}`, { day: day(g.on, locale) });
    return { text: [refused, step].filter(Boolean).join(" · "), turn: g.why !== null };
  };
  const statement = (s: MoneyQueue["statementsToSend"][number]): Line => ({
    id: s.id,
    who: s.owner,
    what: `${s.property} · ${monthLong(s.period, locale)}`,
    amount: exactMoney(s.netMinor, s.currency, locale),
    to: `/owners/statements/${s.id}`,
  });
  const owners = {
    statementsToApprove: {
      testId: "statements-to-approve",
      all: "/owners/statements?state=draft",
      lines: q.statementsToApprove.map(statement),
    },
    statementsToSend: {
      testId: "statements-to-send",
      all: "/owners/statements?state=approved",
      lines: q.statementsToSend.map(statement),
    },
    payoutsToRecord: {
      testId: "payouts-to-record",
      all: "/owners/payouts",
      lines: q.payoutsToRecord.map((p): Line => ({
        id: p.id,
        who: p.owner,
        what: t(`payoutState.${p.state}`),
        amount: exactMoney(p.amountMinor, p.currency, locale),
        to: "/owners/payouts",
      })),
    },
    expensesToApprove: {
      testId: "expenses-to-approve",
      all: "/owners/expenses?state=submitted",
      lines: q.expensesToApprove.map((e): Line => ({
        id: e.id,
        who: e.description,
        what: e.property,
        amount: exactMoney(e.amountMinor, e.currency, locale),
        to: "/owners/expenses?state=submitted",
      })),
    },
  };
  const more = (n: number, href: string) =>
    n > SHOWN ? { href, label: t("seeAllN", { n }) } : null;
  const guests = [owing.total, giveBack.length].filter((n) => n > 0).length;
  const full = Object.entries(owners).filter(([, l]) => l.lines.length > 0);
  // guests on one side and owners on the other; where only owners wait, they take both sides
  const beside = guests > 0 && full.length > 0;
  const stacks = (
    beside ? [full] : [0, 1].map((side) => full.filter((_, i) => i % 2 === side))
  ).filter((s) => s.length > 0);
  const none = [
    ...(owing.total > 0 ? [] : ["owing"]),
    ...(giveBack.length > 0 ? [] : ["giveBack"]),
    ...Object.entries(owners).flatMap(([key, l]) => (l.lines.length > 0 ? [] : [key])),
  ].map((key) => t(`none.${key}`));
  const count = guests + full.length;
  return (
    <section id="waiting" className="flex scroll-mt-6 flex-col gap-4" data-testid="money-waiting">
      <SectionTitle>{t(count > 0 ? "waiting" : "calm")}</SectionTitle>
      <div
        className={
          count > 0
            ? cn("grid grid-cols-1 items-start gap-5", count > 1 && "lg:grid-cols-2")
            : "contents"
        }
      >
        <div className={beside ? STACK : "contents"}>
          {owing.total > 0 ? (
            <List
              title={t("owing.title")}
              hint={t("owing.hint")}
              testId="balance-due"
              all={more(owing.total, "/reservations?view=balance_due")}
              lines={owing.rows.map((g) => ({
                id: g.bookingId,
                who: g.guest ?? g.reference,
                what: `${g.propertyTitle} · ${
                  g.since < today
                    ? t("owing.since", { day: dayMonth(g.since, locale) })
                    : t("owing.today")
                }`,
                next: nextOf(g),
                amount: exactMoney(g.amountMinor, g.currency, locale),
                to: `/reservations/${g.bookingId}`,
              }))}
            />
          ) : null}
          {/* stays here without a line in it: it still says what became of the last one */}
          <ClientMessages namespaces={GIVE_BACK_WORDS}>
            <GiveBack rows={giveBack} />
          </ClientMessages>
        </div>
        {stacks.map((stack) => (
          <div key={stack[0]![0]} className={STACK}>
            {stack.map(([key, { lines, all, testId }]) => (
              <List
                key={key}
                title={t(key)}
                hint={t(`${key}Hint`)}
                testId={testId}
                all={more(lines.length, all)}
                lines={lines}
              />
            ))}
          </div>
        ))}
      </div>
      {none.length > 0 ? (
        <p className="text-sm text-muted" data-testid="money-calm">
          {t("noneWaiting", { what: listed(none, locale) })}
        </p>
      ) : null}
    </section>
  );
}
