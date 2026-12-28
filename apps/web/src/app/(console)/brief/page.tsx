import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import { BRIEF_HOURS } from "@pms/core";
import { Alert, Card, EmptyState, PageHeader } from "@/components/ui";
import { clockPlace } from "@/lib/clock-place";
import { guard } from "@/server/guard";
import { loadBrief } from "./brief.actions";
import { BriefForm } from "./brief-form";
import { MailPreview, SendNow } from "./mail-preview";

export async function generateMetadata() {
  const t = await getTranslations("brief");
  return { title: t("title") };
}

/** A Monday, to count the days of the week from. */
const MONDAY = Date.UTC(2026, 0, 5);
const hourText = (hour: number) => `${String(hour).padStart(2, "0")}:00`;

/**
 * The morning brief (spec 11 §11.2a; personas: the owner-operator, the property manager and the
 * operations coordinator): when it comes on the left, this morning's as it would arrive beside it.
 */
export default async function BriefPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const [sp, page, t, locale, messages] = await Promise.all([
    searchParams,
    guard(() => loadBrief()),
    getTranslations("brief"),
    getLocale(),
    getMessages(),
  ]);
  const { setting } = page;
  const date = (at: number, how: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale === "en" ? "en-GB" : locale, { ...how, timeZone: "UTC" }).format(
      at,
    );
  const weekday = (day: number, style: "short" | "long") =>
    date(MONDAY + (day - 1) * 86_400_000, { weekday: style });
  const to = `\u2066${page.email}\u2069`;
  const zones = [...new Set([setting.timezone, page.homeZone])];
  return (
    <NextIntlClientProvider locale={locale} messages={{ brief: messages.brief }}>
      <div className="flex flex-col gap-5" data-testid="brief-page" data-on={setting.enabled}>
        <PageHeader title={t("title")} description={t("lead")} />
        {sp.done === "on" && page.next ? (
          <Alert tone="success" data-testid="brief-news">
            {t("isOn")}
          </Alert>
        ) : sp.done === "off" && !setting.enabled ? (
          <Alert tone="info" data-testid="brief-news">
            {t("isOff")}
          </Alert>
        ) : null}
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <Card title={t("when")} contentClassName="flex flex-col gap-4">
            <p className="text-sm text-muted" data-testid="brief-next">
              {page.next
                ? t(
                    ({ soon: "soon", today: "nextToday", later: "next" } as const)[page.next.when],
                    {
                      day: date(Date.parse(page.next.day), {
                        weekday: "long",
                        day: "numeric",
                        month: "long",
                      }),
                      time: hourText(setting.hour),
                      email: to,
                    },
                  )
                : t("off", { email: to })}
            </p>
            <BriefForm
              // what was saved comes back in fields that keep what is typed
              key={JSON.stringify(setting)}
              setting={setting}
              zones={zones.map((zone) => ({ zone, place: clockPlace(zone, locale) }))}
              hours={BRIEF_HOURS.map((h) => ({ value: String(h), label: hourText(h) }))}
              days={[1, 2, 3, 4, 5, 6, 7].map((day) => ({
                day,
                short: weekday(day, "short"),
                long: weekday(day, "long"),
              }))}
            />
          </Card>
          <Card
            title={t("todays")}
            description={
              page.mail ? <bdi data-testid="brief-subject">{page.mail.subject}</bdi> : undefined
            }
            contentClassName="flex flex-col gap-4"
          >
            {page.mail ? (
              <>
                <SendNow />
                <MailPreview title={t("todays")} html={page.mail.html} />
              </>
            ) : (
              <EmptyState title={t("quiet.title")} description={t("quiet.body")} />
            )}
          </Card>
        </div>
      </div>
    </NextIntlClientProvider>
  );
}
