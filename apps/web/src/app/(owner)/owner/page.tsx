import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import { periodName } from "@pms/jobs";
import { Dots } from "@/components/dots";
import { amounts } from "@/components/finance";
import Link from "@/components/link";
import { Eyebrow } from "@/components/site";
import { Card, cn, Stat } from "@/components/ui";
import { guard } from "@/server/guard";
import {
  capital,
  channelLabel,
  dayMonth,
  fromTo,
  money,
  nightsBetween,
  percent,
} from "@/lib/format";
import { loadPortalHome, loadPortalStatements, loadPortalWho } from "./portal.actions";
import { OwnerStayForm } from "./owner-stay-form";
import { payableOf, StatementState } from "./statement-state";

/** "March" / "Mar" in the owner's language (a statement period is a UTC calendar month). */
const monthName = (iso: string, style: "long" | "short", locale: string) =>
  new Intl.DateTimeFormat(locale, { month: style, timeZone: "UTC" }).format(
    new Date(`${iso.slice(0, 10)}T00:00:00Z`),
  );

/** So many homes have their nights drawn here; the calendar has them all. */
const STRIPS = 6;

export async function generateMetadata() {
  const t = await getTranslations("owner");
  return { title: t("nav.home") };
}

/**
 * The owner's month at a glance (spec 17 §17.5; persona: the owner): what this month
 * will pay them, occupancy and the average nightly rate, the next payout, the
 * statements to the cent, the next 60 nights of every home, blocking nights for their own
 * stay, and the stays coming up. Guest names stay off this page (PORT-1).
 */
export default async function OwnerHome() {
  const [t, locale, messages] = await Promise.all([
    getTranslations("owner"),
    getLocale(),
    getMessages(),
  ]);
  const [v, statements, who] = await Promise.all([
    guard(() => loadPortalHome()),
    guard(() => loadPortalStatements()),
    guard(() => loadPortalWho()),
  ]);
  const { homes, figures } = v;
  const cur = homes[0]?.currency ?? "EUR";
  const mon = monthName(v.month, "short", locale);
  // one that only carries its amount to the next statement pays nothing
  const nextPayout = statements.find((s) => s.state === "sent" && payableOf(s) > 0);
  const titles = [...new Set(homes.map((h) => h.title))];
  const several = titles.length > 1;
  const net = (s: (typeof statements)[number]) =>
    money(Number(s.totals.netDue ?? 0), s.currency, locale);
  const period = (s: (typeof statements)[number]) =>
    capital(periodName(s.periodFrom, s.periodTo, locale), locale);
  return (
    <div className="flex flex-col gap-5" data-testid="owner-dashboard">
      <div className="flex flex-col gap-1.5">
        {titles.length > 0 && titles.length <= 4 ? <Eyebrow>{titles.join(" · ")}</Eyebrow> : null}
        <h1 className="font-display text-[30px] leading-tight font-extrabold tracking-[-0.025em] text-foreground sm:text-[36px]">
          {several ? t("headlineMany") : t("headline")}
        </h1>
        <p className="sr-only">{t("welcome", { name: who.ownerName })}</p>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat
          label={t("monthSoFar", { month: capital(monthName(v.month, "long", locale), locale) })}
          value={amounts(
            v.drafted.length > 0
              ? v.drafted
              : figures.takings.map((x) => ({ currency: x.currency, minor: x.grossMinor })),
            cur,
            locale,
          )}
          hint={v.drafted.length > 0 ? t("afterSplit") : t("grossNoDraft")}
        />
        <Stat
          label={t("occupancyMonth", { month: mon })}
          value={
            figures.nights > 0 ? percent(figures.nightsSold / figures.nights, { locale }) : "—"
          }
          hint={
            figures.nights > 0
              ? t("nightsOf", { sold: figures.nightsSold, total: figures.nights })
              : undefined
          }
        />
        <Stat
          label={t("adrMonth", { month: mon })}
          value={
            figures.nightsSold > 0
              ? amounts(
                  figures.takings.map((x) => ({
                    currency: x.currency,
                    minor: Math.round(x.grossMinor / Math.max(1, x.nights)),
                  })),
                  cur,
                  locale,
                )
              : "—"
          }
          hint={t("adrHint")}
        />
        <Stat
          label={t("nextPayout")}
          value={nextPayout ? money(payableOf(nextPayout), nextPayout.currency, locale) : "—"}
          hint={
            nextPayout
              ? t("statementOf", { month: monthName(nextPayout.periodFrom, "long", locale) })
              : t("noPayoutDue")
          }
        />
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-5">
          <Card
            title={t("nav.statements")}
            actions={<span className="text-xs text-muted">{t("toTheCent")}</span>}
          >
            {statements.length === 0 ? (
              <p className="text-sm text-muted">{t("noStatements")}</p>
            ) : null}
            {/* a table where there is room for one, rows to tap on a phone */}
            <ul className="divide-y divide-border sm:hidden">
              {statements.slice(0, 4).map((s) => (
                <li key={s.id}>
                  <Link
                    href={`/owner/statements/${s.id}`}
                    className="flex items-center justify-between gap-3 py-3 text-sm"
                  >
                    <span className="min-w-0">
                      <span className="block font-semibold">{period(s)}</span>
                      {several ? (
                        <span className="block truncate text-muted">
                          <bdi>{s.propertyTitle}</bdi>
                        </span>
                      ) : null}
                    </span>
                    <span className="flex shrink-0 flex-col items-end gap-1">
                      <span className="font-semibold tabular-nums">{net(s)}</span>
                      <StatementState s={s} />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
            {statements.length > 0 ? (
              <div className="overflow-x-auto rounded-xl border border-border max-sm:hidden">
                <table className="w-full text-sm">
                  <thead className="bg-surface-secondary text-xs text-muted">
                    <tr>
                      <th className="px-4 py-2.5 text-start font-semibold">{t("month")}</th>
                      <th className="px-4 py-2.5 text-end font-semibold">{t("netRevenue")}</th>
                      <th className="px-4 py-2.5 text-end font-semibold">{t("yourShare")}</th>
                      <th className="px-4 py-2.5 text-start font-semibold">{t("state")}</th>
                      <th className="px-4 py-2.5" />
                    </tr>
                  </thead>
                  <tbody>
                    {statements.slice(0, 6).map((s) => (
                      <tr key={s.id} className="border-t border-border">
                        <td className="px-4 py-3">
                          <Link href={`/owner/statements/${s.id}`} className="hover:text-accent">
                            {period(s)}
                            {several ? (
                              <span className="block text-xs text-muted">
                                <bdi>{s.propertyTitle}</bdi>
                              </span>
                            ) : null}
                          </Link>
                        </td>
                        <td className="px-4 py-3 text-end tabular-nums">
                          {money(Number(s.totals.revenueBasis ?? 0), s.currency, locale)}
                        </td>
                        <td className="px-4 py-3 text-end tabular-nums">{net(s)}</td>
                        <td className="px-4 py-3">
                          <StatementState s={s} />
                        </td>
                        <td className="px-4 py-3 text-end">
                          {s.pdfRef ? (
                            <a
                              href={s.pdfRef}
                              download={`statement-${s.periodFrom.slice(0, 7)}.pdf`}
                              className="font-semibold text-accent"
                              aria-label={t("downloadFor", { month: period(s) })}
                            >
                              PDF
                            </a>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </Card>
          {homes.length > 0 ? (
            <Card title={t("next60")} contentClassName="flex flex-col gap-4">
              {homes.slice(0, STRIPS).map((h) => (
                <div key={h.id}>
                  {several ? (
                    <Link
                      href={`/owner/calendar?home=${h.id}`}
                      className="mb-1.5 flex items-baseline justify-between gap-3 text-sm font-semibold hover:text-accent"
                    >
                      <span className="block truncate">
                        <bdi>{h.title}</bdi>
                      </span>
                      <span className="shrink-0 text-xs font-normal text-muted">
                        {t("nightsOf", { sold: h.booked.length, total: v.nights.length })}
                      </span>
                    </Link>
                  ) : null}
                  <div
                    className="grid grid-cols-[repeat(30,minmax(0,1fr))] gap-1"
                    role="img"
                    aria-label={t("next60Label", {
                      booked: h.booked.length,
                      blocked: h.closed.length,
                    })}
                  >
                    {v.nights.map((date) => (
                      <span
                        key={date}
                        title={dayMonth(date, locale)}
                        className={cn(
                          "h-[22px] rounded-[5px]",
                          h.booked.includes(date)
                            ? "bg-accent"
                            : h.closed.includes(date)
                              ? "bg-warning/60"
                              : "bg-border",
                        )}
                      />
                    ))}
                  </div>
                </div>
              ))}
              <p className="text-[13px] text-muted">{t("next60Hint")}</p>
            </Card>
          ) : null}
        </div>

        <div className="flex min-w-0 flex-col gap-5">
          <Card title={t("blockTitle")}>
            {homes.length === 0 ? (
              <p className="text-sm text-muted">{t("noProperties")}</p>
            ) : (
              <NextIntlClientProvider locale={locale} messages={{ owner: messages.owner }}>
                <OwnerStayForm
                  homes={homes.map(({ id, propertyId, title }) => ({ id, propertyId, title }))}
                  min={v.nights[0]!}
                  hint={t("blockHint")}
                />
              </NextIntlClientProvider>
            )}
          </Card>
          <Card title={t("upcoming")}>
            {v.upcoming.length === 0 ? (
              <p className="text-sm text-muted">{t("noneComing")}</p>
            ) : (
              <ul className="flex flex-col gap-2.5 text-sm">
                {v.upcoming.slice(0, 5).map((s) => (
                  <li key={s.id} className="flex justify-between gap-3">
                    <span className="min-w-0">
                      <span className="block">
                        <Dots
                          parts={[
                            fromTo(dayMonth(s.from, locale), dayMonth(s.to, locale), locale),
                            t("nightsCount", { count: nightsBetween(s.from, s.to) }),
                          ]}
                        />
                      </span>
                      {several ? (
                        <span className="block truncate text-xs text-muted">
                          <bdi>{s.propertyTitle}</bdi>
                        </span>
                      ) : null}
                    </span>
                    <span className="shrink-0 text-muted">
                      {channelLabel(s.channel, t("direct"))}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            <Link
              href="/owner/calendar"
              className="self-start text-sm font-semibold text-accent hover:underline"
            >
              {t("openCalendar")}
            </Link>
          </Card>
          <Card title={t("questions")}>
            <p className="text-sm text-muted">{t("questionsBody", { manager: who.orgName })}</p>
          </Card>
        </div>
      </div>
    </div>
  );
}
