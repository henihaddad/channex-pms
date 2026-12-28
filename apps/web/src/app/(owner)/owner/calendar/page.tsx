import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import type { HomeStay } from "@pms/db";
import { Dots } from "@/components/dots";
import { Card, ConfirmSubmit, PageTitle } from "@/components/ui";
import { guard } from "@/server/guard";
import { stillTheirs, type OwnNights } from "@/server/owner-portal";
import { channelColour } from "@/lib/channels";
import { channelLabel, money, nightsBetween, stay } from "@/lib/format";
import { giveStayBackAction, loadPortalMonth } from "../portal.actions";
import { OwnerMonth, type MonthEntry } from "./owner-month";

export async function generateMetadata() {
  const t = await getTranslations("owner");
  return { title: t("nav.calendar") };
}

const one = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);

const after = (iso: string): string => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};
/** Nights that follow each other, as half-open stretches. */
const stretches = (nights: readonly string[]): Array<{ from: string; to: string }> => {
  const out: Array<{ from: string; to: string }> = [];
  for (const d of nights) {
    const now = out.at(-1);
    if (now?.to === d) now.to = after(d);
    else out.push({ from: d, to: after(d) });
  }
  return out;
};

/**
 * Their calendar (PORT-1, PORT-3; persona: the owner checking on their place): one home and one month,
 * who stays there by first name, dates and channel, which nights are closed and why, and nights of
 * their own, which they keep and give back themselves.
 */
export default async function OwnerCalendar({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const q = await searchParams;
  const [t, locale, messages] = await Promise.all([
    getTranslations("owner"),
    getLocale(),
    getMessages(),
  ]);
  const v = await guard(() => loadPortalMonth({ home: one(q.home), month: one(q.month) }));
  const { home } = v;
  if (!home)
    return (
      <div className="space-y-4">
        <PageTitle>{t("nav.calendar")}</PageTitle>
        <Card className="text-sm text-muted">{t("noProperties")}</Card>
      </div>
    );
  const until = new Date(`${v.first}T00:00:00Z`);
  until.setUTCMonth(until.getUTCMonth() + 1);
  const next = until.toISOString().slice(0, 10);
  const shown = (x: { from: string; to: string }) => x.from < next && x.to > v.first;
  const why = (reason: string, mine: boolean) =>
    mine ? t("yourStay") : t(`closed.${t.has(`closed.${reason}`) ? reason : "other"}`);
  const guest = (s: HomeStay) => s.guest ?? t("guest");
  const booked = v.stays.filter((s) => !s.cancelled);
  const gone = v.stays.filter((s) => s.cancelled && shown(s));
  const closed = [
    ...v.closures.map((c) => ({ ...c, why: why(c.reason, c.mine) })),
    ...stretches(v.elsewhere).map((x) => ({
      ...x,
      id: x.from,
      propertyId: home.propertyId,
      reason: "elsewhere",
      mine: false,
      why: t("closed.elsewhere"),
    })),
  ].sort((a, b) => (a.from < b.from ? -1 : 1));
  const entries: MonthEntry[] = [
    ...booked.map((s) => ({
      from: s.from,
      to: s.to,
      kind: "guest" as const,
      label: guest(s),
      channel: s.channel,
      channelName: channelLabel(s.channel, t("direct")),
    })),
    ...closed.map((c) => ({
      from: c.from,
      to: c.to,
      kind: c.mine ? ("mine" as const) : ("closed" as const),
      label: c.why,
      channel: null,
      channelName: null,
    })),
  ];
  const [here, shut] = [booked.filter(shown), closed.filter(shown)];
  const nights = (x: { from: string; to: string }) =>
    t("nightsCount", { count: nightsBetween(x.from, x.to) });
  const row = (s: HomeStay) => (
    <li key={s.id} className="flex items-center gap-3 py-2.5" data-testid="owner-booking">
      <span
        aria-hidden="true"
        className="h-9 w-1 shrink-0 rounded-full"
        style={{ background: channelColour(s.channel) }}
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-semibold">
          <bdi>{guest(s)}</bdi>
        </span>
        <span className="block text-sm text-muted">
          <Dots parts={[stay(s.from, s.to, locale), nights(s)]} />
        </span>
      </span>
      <bdi className="shrink-0 text-sm text-muted">{channelLabel(s.channel, t("direct"))}</bdi>
    </li>
  );
  return (
    <div className="flex flex-col gap-4">
      <div>
        <PageTitle>{t("nav.calendar")}</PageTitle>
        <p className="mt-1 text-sm text-muted">
          {v.homes.length > 1 ? t("calendarHint") : <bdi>{home.title}</bdi>}
        </p>
      </div>
      <NextIntlClientProvider locale={locale} messages={{ owner: messages.owner }}>
        <OwnerMonth
          // another home is another calendar; another month is not, a stay may reach into it
          key={home.id}
          homes={v.homes.map(({ id, propertyId, title }) => ({ id, propertyId, title }))}
          home={home}
          mayStay={stillTheirs([home], v.today).length > 0}
          first={v.first}
          today={v.today}
          entries={entries}
          hint={v.own ? ownWords(v.own, t, locale) : null}
        >
          <Card title={t("whoStays")}>
            {here.length === 0 ? <p className="text-sm text-muted">{t("noBookings")}</p> : null}
            <ul className="divide-y divide-border">{here.map(row)}</ul>
            {gone.length > 0 ? (
              <details className="text-sm">
                <summary className="cursor-pointer text-muted">
                  {t("cancelledStays", { n: gone.length })}
                </summary>
                <ul className="divide-y divide-border">{gone.map(row)}</ul>
              </details>
            ) : null}
          </Card>
          {shut.length > 0 ? (
            <Card title={t("blocks")}>
              <ul className="divide-y divide-border">
                {shut.map((c) => (
                  <li
                    key={c.id}
                    className="flex items-center gap-3 py-2.5"
                    data-testid="owner-block"
                    data-reason={c.reason}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block font-semibold">{c.why}</span>
                      <span className="block text-sm text-muted">
                        <Dots parts={[stay(c.from, c.to, locale), nights(c)]} />
                      </span>
                    </span>
                    {c.mine && c.to > v.today ? (
                      <form action={giveStayBackAction}>
                        <input type="hidden" name="id" value={c.id} />
                        <input type="hidden" name="propertyId" value={c.propertyId} />
                        <ConfirmSubmit
                          variant="secondary"
                          title={t("giveBackTitle")}
                          body={t("giveBackBody", {
                            nights: stay(c.from < v.today ? v.today : c.from, c.to, locale),
                          })}
                          confirmLabel={t("giveBackYes")}
                          cancelLabel={t("giveBackNo")}
                          pendingLabel={t("givingBack")}
                          testId="give-back"
                        >
                          {t("giveBack")}
                        </ConfirmSubmit>
                      </form>
                    ) : null}
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}
        </OwnerMonth>
      </NextIntlClientProvider>
    </div>
  );
}

/** What nights of their own cost, and how many they have kept in the year shown. */
function ownWords(
  own: OwnNights,
  t: Awaited<ReturnType<typeof getTranslations<"owner">>>,
  locale: string,
): string {
  const kept = { used: own.used, year: String(own.year) };
  if (own.nightlyMinor === null)
    return own.allowance === null ? t("own.free") : t("own.freeN", { ...kept, n: own.allowance });
  const amount = money(own.nightlyMinor, own.currency, locale);
  return own.allowance
    ? t("own.after", { ...kept, n: own.allowance, amount })
    : t("own.paid", { ...kept, amount });
}
