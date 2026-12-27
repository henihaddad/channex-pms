import { getLocale, getTranslations } from "next-intl/server";
import { Dotted } from "@/components/dotted";
import Link from "@/components/link";
import { Card, cn } from "@/components/ui";
import { channelLabel, clock, dayMonth, money, stay } from "@/lib/format";
import type { TodayActivity } from "@/server/today";

/** What guests did since yesterday: booked, changed their dates, cancelled. The latest first. */
export async function Activity({
  rows,
  today,
  zone,
}: {
  rows: readonly TodayActivity[];
  today: string;
  zone: string;
}) {
  const t = await getTranslations("today.news");
  const locale = await getLocale();
  const dayThere = (iso: string) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: zone, dateStyle: "short" }).format(new Date(iso));
  const when = (iso: string) => {
    const on = dayThere(iso);
    if (on === today) return clock(iso, zone, locale);
    return on < today ? t("yesterday") : dayMonth(on, locale);
  };
  return (
    <Card title={t("title")} data-testid="activity">
      {rows.length === 0 ? (
        <p className="text-sm text-muted">{t("none")}</p>
      ) : (
        <ul className="flex flex-col">
          {rows.map((r) => (
            <li
              key={r.bookingId}
              className="border-b border-border/70 py-2.5 text-sm first:pt-0 last:border-b-0 last:pb-0"
            >
              <Link href={`/reservations/${r.bookingId}`} className="group flex items-start gap-3">
                <span
                  aria-hidden="true"
                  className={cn(
                    "mt-1.5 h-2 w-2 shrink-0 rounded-full",
                    r.what === "cancelled" || r.double
                      ? "bg-danger"
                      : r.what === "new"
                        ? "bg-success"
                        : "bg-accent",
                  )}
                />
                <span className="min-w-0 flex-1">
                  <span className="group-hover:underline">
                    <strong className="font-semibold" dir="auto">
                      {r.guest}
                    </strong>{" "}
                    {t(r.what === "modified" ? (r.was ? "moved" : "changed") : r.what)}
                  </span>
                  <span className="block text-xs leading-snug text-muted">
                    <Dotted
                      parts={[
                        r.was
                          ? t("was", {
                              now: stay(r.arrivalDate, r.departureDate, locale),
                              was: stay(r.was.arrival, r.was.departure, locale),
                            })
                          : stay(r.arrivalDate, r.departureDate, locale),
                        r.what === "new" ? money(r.totalMinor, r.currency, locale) : null,
                        r.place,
                        channelLabel(r.channel, t("direct")),
                        r.needsRoom ? t("needsRoom") : null,
                        r.double ? t("double") : null,
                      ]}
                    />
                  </span>
                </span>
                <span className="shrink-0 text-xs text-muted tabular-nums">{when(r.at)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
