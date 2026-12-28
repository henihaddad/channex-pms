import { getLocale, getTranslations } from "next-intl/server";
import { Dots } from "@/components/dots";
import Link from "@/components/link";
import { Card, EmptyState, LinkButton, PageHeader } from "@/components/ui";
import { capital, dateThere, dayInWords, elapsed, longMoment, money, stay } from "@/lib/format";
import { guard } from "@/server/guard";
import type { QuoteLine } from "@/server/quotes";
import { loadQuotes } from "./quotes.actions";
import { StandingChip } from "./standing";

export async function generateMetadata() {
  const t = await getTranslations("quotes");
  return { title: t("title") };
}

type Say = (key: string, values?: Record<string, string | number>) => string;

/**
 * Quotes (spec 10 §10.5b; personas: the reservations agent, the owner-operator): who still has to
 * answer and until when, whether they have looked at it, and whether the nights are kept for them.
 */
export default async function QuotesPage() {
  const [quotes, t, locale] = await Promise.all([
    guard(() => loadQuotes()),
    getTranslations("quotes"),
    getLocale(),
  ]);
  const waiting = quotes.filter((q) => q.standing === "open");
  const rest = quotes.filter((q) => q.standing !== "open");
  return (
    <div className="space-y-5" data-testid="quotes-page">
      <PageHeader
        title={t("title")}
        description={t("lead")}
        actions={
          <LinkButton href="/reservations/quotes/new" variant="primary" data-testid="new-quote">
            {t("new")}
          </LinkButton>
        }
      />
      {quotes.length === 0 ? (
        <Card>
          <EmptyState
            title={t("none")}
            description={t("noneHint")}
            action={
              <LinkButton href="/reservations/quotes/new" variant="primary">
                {t("new")}
              </LinkButton>
            }
          />
        </Card>
      ) : (
        <>
          <Card title={t("waiting", { n: waiting.length })}>
            {waiting.length === 0 ? (
              <p className="text-sm text-muted">{t("noneWaiting")}</p>
            ) : (
              <Lines quotes={waiting} t={t} locale={locale} />
            )}
          </Card>
          {rest.length > 0 ? (
            <Card title={t("answered")}>
              <Lines quotes={rest} t={t} locale={locale} />
            </Card>
          ) : null}
        </>
      )}
    </div>
  );
}

function Lines({ quotes, t, locale }: { quotes: QuoteLine[]; t: Say; locale: string }) {
  const now = new Date();
  const ago = (iso: string) => elapsed(iso, now, locale);
  const since = (q: QuoteLine): string | null =>
    q.standing === "accepted" && q.acceptedAt
      ? t("line.accepted", { date: dayInWords(dateThere(q.acceptedAt, q.timezone), locale) })
      : q.standing !== "open"
        ? null
        : q.seenAt
          ? t("line.opened", { ago: ago(q.seenAt) })
          : q.sentAt
            ? t("line.sent", { ago: ago(q.sentAt) })
            : null;
  return (
    <ul className="-my-1 divide-y divide-border" data-testid="quote-lines">
      {quotes.map((q) => (
        <li
          key={q.id}
          className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-1 py-3.5 text-sm"
          data-testid="quote-line"
        >
          <div className="min-w-0">
            <Link
              href={`/reservations/quotes/${q.id}`}
              className="block truncate font-semibold hover:underline"
            >
              <bdi>{q.guest || t("nobody")}</bdi>
            </Link>
            <p className="text-muted">
              <Dots
                parts={[q.home, stay(q.arrival, q.departure, locale), t("guests", { n: q.guests })]}
              />
            </p>
            {q.standing === "open" ? (
              <p className="mt-0.5 text-[13px] text-muted">
                <Dots
                  parts={[
                    since(q),
                    t("line.until", { when: longMoment(q.validUntil, q.timezone, locale) }),
                    t(q.kept ? "line.kept" : "line.onSale"),
                  ]
                    .filter((x) => x !== null)
                    .map((x, i) => (i === 0 ? capital(x, locale) : x))}
                />
              </p>
            ) : q.bookingId ? (
              <p className="mt-0.5 text-[13px]">
                {since(q)}{" "}
                <Link
                  href={`/reservations/${q.bookingId}`}
                  className="font-semibold text-accent hover:underline"
                >
                  {t("toReservation")}
                </Link>
              </p>
            ) : null}
          </div>
          <div className="flex flex-col items-end gap-1.5">
            <span className="font-semibold tabular-nums">
              {money(q.totalMinor, q.currency, locale)}
            </span>
            <StandingChip q={q} t={t} />
          </div>
        </li>
      ))}
    </ul>
  );
}
