import { getTranslations } from "next-intl/server";
import { stayStatus } from "@pms/core";
import Link from "@/components/link";
import { Card, EmptyState } from "@/components/ui";
import { asWritten, dotted, exactMoney, nightsBetween, stayYear } from "@/lib/format";
import type { GuestStayLine } from "@/server/guests";
import { ChannelDot, StatusChip, partyWords } from "../../words";
import { SameGuests } from "../same";
import { asSide, nameOf } from "../words";
import { SplitStays } from "./forms";
import { sameWords, type GuestPart } from "./part";

/** Everything they booked: what is to come first, then the past, the latest stay first. */
export async function Stays({ v, t, locale, className }: GuestPart & { className?: string }) {
  const tr = await getTranslations("reservations");
  const name = nameOf(v.guest, t);
  /** "Room 2" where a room is only a number: a bare "2" beside "2 nights" says nothing. */
  const room = (units: string | null) =>
    units && !/\p{L}/u.test(units)
      ? t("one.room", { n: units.split(",").length, name: units })
      : units;
  const line = (s: GuestStayLine) =>
    dotted(
      locale,
      s.propertyTitle,
      s.unitNames !== s.propertyTitle && room(s.unitNames),
      t("nights", { n: nightsBetween(s.arrivalDate, s.departureDate) }),
      partyWords(s.adults, s.children, tr),
    );
  // each way they booked, with the stays that came under it
  const ways = new Map<string, GuestStayLine[]>();
  for (const s of v.stays) if (s.guestId) ways.set(s.guestId, [...(ways.get(s.guestId) ?? []), s]);
  return (
    <Card
      title={t("one.stays")}
      {...(className ? { className } : {})}
      data-testid="guest-stay-list"
    >
      {v.stays.length === 0 ? (
        <EmptyState title={t("one.noStays")} description={t("one.noStaysHint")} />
      ) : (
        <ul className="flex flex-col divide-y divide-border/70">
          {v.stays.map((s) => (
            <li key={s.id} className="flex flex-col gap-1 py-3 text-sm first:pt-0 last:pb-0">
              <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
                <span className="min-w-0 flex-[1_1_12rem]">
                  <Link
                    href={`/reservations/${s.id}`}
                    className="font-semibold hover:underline"
                    data-stay={s.id}
                  >
                    {stayYear(s.arrivalDate, s.departureDate, v.today, locale)}
                  </Link>
                  <span className="block text-xs text-muted">{line(s)}</span>
                </span>
                <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
                  <ChannelDot otaName={s.otaName} direct={t("direct")} />
                  <StatusChip
                    status={stayStatus({
                      status: s.status,
                      mappingState: s.mappingState,
                      unassignedRooms: s.unassignedRooms,
                      unacknowledged: s.unacknowledged,
                      stayStates: s.stayStates,
                    })}
                    t={tr}
                  />
                  <span className="tabular-nums">
                    {exactMoney(Number(s.totalAmountMinor), s.currency, locale)}
                  </span>
                </span>
              </div>
              {s.guestFullName && s.guestFullName !== name ? (
                <p className="text-xs text-muted">{t("one.bookedAs", { name: s.guestFullName })}</p>
              ) : null}
              {s.askedFor.length > 0 ? (
                <p className="text-xs wrap-anywhere" data-testid="asked-then">
                  {t("one.asked", { text: asWritten(locale, ...s.askedFor) })}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {v.can.change && !v.erasedAt ? (
        <div className="mt-3 flex flex-col gap-3 border-t border-border/70 pt-3 text-sm">
          {ways.size > 1 ? (
            <SplitStays
              id={v.guest.id}
              stays={[...ways].map(([row, stays]) => ({
                row,
                name: stays[0]!.guestFullName || name,
                line: stays
                  .map((s) =>
                    dotted(
                      locale,
                      stayYear(s.arrivalDate, s.departureDate, v.today, locale),
                      s.propertyTitle,
                    ),
                  )
                  .join(", "),
              }))}
              words={{
                open: t("split.open"),
                hint: t("split.hint"),
                go: t("split.go"),
                going: t("split.going"),
                notAll: t("split.notAll"),
              }}
            />
          ) : null}
          <SameGuests
            pairs={[]}
            words={sameWords(t)}
            search={{
              me: asSide(v.guest, v.today, t, locale),
              words: {
                open: t("same.find"),
                hint: t("same.findHint"),
                label: t("search"),
                go: t("searchGo"),
                going: t("same.finding"),
                none: t("none.title"),
              },
            }}
          />
        </div>
      ) : null}
    </Card>
  );
}
