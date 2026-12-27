import Link from "@/components/link";
import { Card, Chip, LinkButton, SubmitButton } from "@/components/ui";
import { channelName } from "@/lib/channels";
import { clock, dayMonth, dayThere, instant, stay as stayDates } from "@/lib/format";
import { listWords, nightsWords, stretches } from "@/lib/nights";
import type { Clash } from "@/server/moves";
import { acceptClashAction } from "./move.actions";
import { placeName } from "@/lib/place-name";

type Say = (key: string, values?: Record<string, string | number>) => string;

/** "Fri 2 to Sat 3 Jan and Mon 5 Jan". */
export const clashNights = (nights: readonly string[], locale: string): string =>
  listWords(
    stretches(nights).map((n) => nightsWords(n, locale)),
    locale,
  );

/**
 * Who is on the way to the same rooms, side by side, with who booked first: the choice of whom to
 * move belongs to the host (spec 06 §6.2b).
 */
export function ClashCard({
  clash,
  bookingRoomId,
  timezone,
  guestFallback,
  canMove,
  t,
  locale,
}: {
  clash: Clash;
  /** The one this page moves. */
  bookingRoomId: string;
  timezone: string;
  guestFallback: string;
  canMove: boolean;
  t: Say;
  locale: string;
}) {
  const nights = clashNights(clash.nights, locale);
  const name = (s: Clash["stays"][number]) => s.guest?.short ?? guestFallback;
  const here = clash.stays.find((s) => s.bookingRoomId === bookingRoomId);
  const days = clash.stays.map((s) => dayThere(instant(s.bookedAt), timezone));
  // two bookings of one day are told apart by the hour
  const sameDay = new Set(days).size < days.length;
  const bookedWhen = (iso: string, i: number) => {
    const time = clock(instant(iso).toISOString(), timezone, locale);
    return `${dayMonth(days[i]!, locale)}${sameDay ? ` ${time}` : ""}`;
  };
  const last = clash.stays.length - 1;
  return (
    <Card
      title={
        clash.kind === "stays"
          ? t("clash.stays", { by: clash.by, nights })
          : t("clash.closed", { nights })
      }
      description={t(clash.kind === "stays" ? "clash.staysLead" : "clash.closedLead")}
      className="border-danger/40"
      data-testid="clash"
      data-kind={clash.kind}
      actions={
        clash.kind === "closed" && here ? (
          <LinkButton
            href={`/calendar?propertyId=${here.propertyId}&from=${clash.nights[0]}`}
            size="sm"
          >
            {t("clash.openCalendar")}
          </LinkButton>
        ) : null
      }
    >
      <ul className="flex flex-col divide-y divide-border rounded-card border border-border">
        {clash.stays.map((s, i) => (
          <li
            key={s.bookingRoomId}
            className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3 text-sm"
          >
            <span className="flex min-w-0 flex-col gap-1">
              <span className="flex flex-wrap items-center gap-2">
                <Link
                  href={`/reservations/${s.bookingId}`}
                  className="font-semibold hover:underline"
                >
                  <bdi>{name(s)}</bdi>
                </Link>
                <Chip size="sm">{channelName(s.otaName)}</Chip>
              </span>
              <span className="text-xs text-muted">
                {[
                  stayDates(s.arrivalDate, s.departureDate, locale),
                  <bdi key="place">{placeName(s)}</bdi>,
                  t(
                    last === 0
                      ? "clash.booked"
                      : i === 0
                        ? "clash.first"
                        : i === last
                          ? "clash.last"
                          : "clash.booked",
                    { when: bookedWhen(s.bookedAt, i) },
                  ),
                ].flatMap((x, n) => (n === 0 ? [x] : [" · ", x]))}
              </span>
            </span>
            {clash.kind === "closed" ? null : s.bookingRoomId === bookingRoomId ? (
              <Chip size="sm" color="accent">
                {t("clash.thisOne")}
              </Chip>
            ) : (
              <LinkButton
                variant="outline"
                size="sm"
                href={`/reservations/${s.bookingId}/move?room=${s.bookingRoomId}`}
              >
                {t("clash.instead", { name: s.guest?.first ?? guestFallback })}
              </LinkButton>
            )}
          </li>
        ))}
      </ul>
      {clash.kind === "stays" && here && !here.solves ? (
        <p className="text-sm text-warning-soft-foreground">
          {t("clash.notEnough", { name: here.guest?.first ?? guestFallback })}
        </p>
      ) : null}
      {clash.accepted ? (
        <p className="text-xs text-muted">{t("clash.accepted")}</p>
      ) : clash.alertId && here && canMove ? (
        <form action={acceptClashAction} className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <input type="hidden" name="bookingId" value={here.bookingId} />
          <input type="hidden" name="propertyId" value={here.propertyId} />
          <input type="hidden" name="alertId" value={clash.alertId} />
          <SubmitButton variant="ghost" size="sm" testId="accept-clash">
            {t("clash.accept")}
          </SubmitButton>
          <span className="min-w-0 flex-1 basis-60 text-xs text-muted">
            {t("clash.acceptHint")}
          </span>
        </form>
      ) : null}
    </Card>
  );
}
