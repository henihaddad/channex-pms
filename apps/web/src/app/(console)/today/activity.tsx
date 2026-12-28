import { getLocale, getTranslations } from "next-intl/server";
import { LocalDate } from "@pms/core";
import type { ReservationRow } from "@pms/db";
import Link from "@/components/link";
import { Card } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { channelName } from "@/lib/channels";
import { clock, dayMonth, dotted, money } from "@/lib/format";
import { guestNames } from "@/server/guest-name";

const SHOWN = 6;

/** What happened to the bookings since yesterday, newest first, on the listings' own clock. */
export async function Activity({
  rows,
  today,
  timezone,
}: {
  rows: readonly ReservationRow[];
  today: string;
  timezone: string;
}) {
  const [t, tt, { named }, locale] = await Promise.all([
    getTranslations("dashboard"),
    getTranslations("dashboard.t"),
    guestNames(),
    getLocale(),
  ]);
  const yesterday = LocalDate.parse(today).plusDays(-1).toString();
  const dayOf = (iso: string) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(new Date(iso));
  const when = (iso: string) => {
    const d = dayOf(iso);
    return d === today
      ? clock(new Date(iso).toISOString(), timezone, locale)
      : d === yesterday
        ? tt("act.yesterday")
        : dayMonth(d, locale);
  };
  const line = (r: ReservationRow) => {
    const range = `${dayMonth(r.arrivalDate, locale)}–${dayMonth(r.departureDate, locale)}`;
    const who = named(r.guestName);
    if (r.status === "cancelled")
      return {
        dot: "bg-danger",
        lead: tt("act.cancelled"),
        text: `${who}, ${range}`,
        note: tt("act.reopened"),
      };
    const isNew = dayOf(r.createdAt) >= yesterday;
    return {
      dot: isNew ? "bg-badge" : "bg-accent",
      lead: isNew ? tt("act.newBooking") : who,
      text: isNew
        ? `${who}, ${range}, ${money(r.totalAmountMinor, r.currency, locale)}`
        : tt("act.changed"),
      note: r.mappingState !== "mapped" || r.unassignedRooms > 0 ? tt("act.needsRoom") : null,
    };
  };
  return (
    <Card
      title={t("activity")}
      data-testid="activity"
      actions={
        <Link
          href="/reservations?view=modified_since_yesterday"
          className="text-xs font-semibold text-accent hover:underline"
        >
          {tt("all")}
        </Link>
      }
    >
      {rows.length === 0 ? <p className="text-sm text-muted">{t("nothingYet")}</p> : null}
      <ul className="-my-1 flex flex-col">
        {rows.slice(0, SHOWN).map((r) => {
          const x = line(r);
          return (
            <li
              key={r.id}
              className="flex items-start gap-3 border-b border-border/70 py-2.5 text-sm last:border-b-0"
            >
              <span
                aria-hidden="true"
                className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", x.dot)}
              />
              <Link href={`/reservations/${r.id}`} className="min-w-0 flex-1 hover:underline">
                <strong className="font-semibold">{x.lead}</strong> {x.text}
                <span className="block truncate text-xs text-muted">
                  {dotted(locale, channelName(r.otaName, tt("direct")), r.propertyTitle, x.note)}
                </span>
              </Link>
              <span className="shrink-0 text-xs text-muted tabular-nums">{when(r.updatedAt)}</span>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
