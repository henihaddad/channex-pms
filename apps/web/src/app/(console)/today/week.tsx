import { getLocale, getTranslations } from "next-intl/server";
import Link from "@/components/link";
import { Card } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { day, percent } from "@/lib/format";
import { listWords } from "@/lib/nights";
import type { TodayView } from "@/server/today";

const SOFT_BPS = 5000;

/** How full the next seven nights are, and which of them are soft; each night opens the calendar. */
export async function Week({ nights }: { nights: TodayView["next7"] }) {
  const [t, tt, locale] = await Promise.all([
    getTranslations("dashboard"),
    getTranslations("dashboard.t"),
    getLocale(),
  ]);
  const weekday = (iso: string, style: "short" | "long") =>
    new Intl.DateTimeFormat(locale === "en" ? "en-GB" : locale, {
      weekday: style,
      timeZone: "UTC",
    }).format(new Date(`${iso}T12:00:00Z`));
  const share = (bps: number | null) => percent(bps === null ? null : bps / 10_000, { locale });
  const soft = nights.filter((n) => n.occupancyBps !== null && n.occupancyBps < SOFT_BPS);
  return (
    <Card title={t("next7")}>
      <ul className="grid grid-cols-7 gap-1.5" data-testid="next7">
        {nights.map((n) => (
          <li key={n.date}>
            <Link
              href={`/calendar?from=${n.date}`}
              aria-label={`${day(n.date, locale)}: ${share(n.occupancyBps)}`}
              className="flex flex-col items-center gap-1.5 rounded-lg py-1.5 text-xs hover:bg-background"
            >
              <span className="text-muted">{weekday(n.date, "short")}</span>
              <span className="flex h-16 w-full items-end px-1">
                <span
                  className={cn(
                    "block w-full rounded-t-[4px]",
                    n.occupancyBps === null
                      ? "bg-default"
                      : n.occupancyBps < SOFT_BPS
                        ? "bg-accent/45"
                        : "bg-accent",
                  )}
                  style={{ height: `${Math.max(3, (n.occupancyBps ?? 10_000) / 100)}%` }}
                />
              </span>
              <span className="font-semibold tabular-nums">{share(n.occupancyBps)}</span>
            </Link>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-sm text-muted">
        {soft.length === 0
          ? tt("softNone")
          : tt("soft", {
              days: listWords(
                soft.map((n) => weekday(n.date, "long")),
                locale,
              ),
              n: soft.length,
            })}
      </p>
    </Card>
  );
}
