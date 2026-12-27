import { getLocale, getTranslations } from "next-intl/server";
import Link from "@/components/link";
import { Card, cn } from "@/components/ui";
import { day, listed, percent } from "@/lib/format";
import type { TodayNumbers } from "@pms/db";

type Night = TodayNumbers["nights"][number];
/** Less than half the rooms sold. */
const isSoft = (n: Night) => n.rooms > 0 && n.sold * 2 < n.rooms;
const BAR_PX = 72;

/**
 * The next seven nights over all places: a bar per night from one baseline, with its figure
 * above. A night less than half sold is drawn lighter and named below.
 */
export async function Week({ nights }: { nights: readonly Night[] }) {
  const t = await getTranslations("today.week");
  const td = await getTranslations("dashboard");
  const locale = await getLocale();
  const word = (iso: string, weekday: "short" | "long") =>
    new Intl.DateTimeFormat(locale === "en" ? "en-GB" : locale, {
      weekday,
      timeZone: "UTC",
    }).format(new Date(`${iso}T12:00:00Z`));
  const share = (n: Night) => percent(n.rooms > 0 ? n.sold / n.rooms : null, { locale });
  const soft = nights.filter(isSoft);
  return (
    <Card title={td("next7")}>
      <ol className="grid grid-cols-7 gap-1.5" data-testid="next7">
        {nights.map((n) => (
          <li key={n.date}>
            <Link
              href={`/calendar?from=${n.date}`}
              className="flex flex-col items-center gap-1.5 rounded-lg py-1 text-xs hover:bg-default"
              title={`${day(n.date, locale)}: ${td("unitsTonight", { sold: n.sold, total: n.rooms })}`}
            >
              <span className="flex h-24 w-full flex-col items-center justify-end gap-1 px-1.5">
                <span className="font-semibold tabular-nums">{share(n)}</span>
                <span
                  aria-hidden="true"
                  className={cn(
                    "w-full max-w-9 rounded-t-[4px]",
                    n.rooms === 0 ? "bg-default" : isSoft(n) ? "bg-accent/45" : "bg-accent",
                  )}
                  style={{
                    height: `${String(Math.max(2, n.rooms > 0 ? (n.sold / n.rooms) * BAR_PX : 0))}px`,
                  }}
                />
              </span>
              <span className="w-full border-t border-border pt-1 text-center text-muted">
                {word(n.date, "short")}
              </span>
            </Link>
          </li>
        ))}
      </ol>
      <p className="mt-3 text-sm text-muted">
        {soft.length === 0
          ? t("fine", { n: nights.reduce((sum, n) => sum + Math.max(0, n.rooms - n.sold), 0) })
          : soft.length > 3
            ? t("softMany", { n: soft.length })
            : t("soft", {
                days: listed(
                  soft.map((n) => word(n.date, "long")),
                  locale,
                ),
              })}
      </p>
    </Card>
  );
}
