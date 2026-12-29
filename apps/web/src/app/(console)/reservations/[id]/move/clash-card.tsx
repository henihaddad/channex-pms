import { localTime } from "@pms/core";
import { Dotted } from "@/components/dotted";
import Link from "@/components/link";
import { Card, Chip, LinkButton, SubmitButton } from "@/components/ui";
import { canBeOneGuest, isOurs } from "@/lib/clash";
import {
  channelLabel,
  dayMonth,
  instantOf,
  listed,
  nightRuns,
  stay as stayDates,
} from "@/lib/format";
import { placeName } from "@/lib/place";
import type { Clash, ClashStay } from "@/server/moves";
import { acceptClashAction, sameGuestAction } from "./move.actions";

type Say = (key: string, values?: Record<string, string | number>) => string;

/**
 * Who is on the way to the same rooms, side by side, with who booked first: the choice of whom to
 * move belongs to the host (spec 06 §6.2b). A guest in the calendar of a linked site cannot be moved
 * from here, and may be the one the host has typed in with other dates (spec 06 §6.7a).
 */
export function ClashCard({
  clash,
  bookingRoomId,
  timezone,
  words,
  canMove,
  t,
  locale,
}: {
  clash: Clash;
  /** The one this page moves. */
  bookingRoomId: string;
  timezone: string;
  /** For a guest without a name, and for a booking no channel brought. */
  words: { guest: string; direct: string };
  canMove: boolean;
  t: Say;
  locale: string;
}) {
  const nights = nightRuns(clash.nights, locale);
  const here = clash.stays.filter(isOurs).find((s) => s.bookingRoomId === bookingRoomId);
  const sites = [...new Set(clash.stays.flatMap((s) => s.link?.name ?? []))];
  const name = here?.guest?.first ?? words.guest;
  const booked = clash.stays.map((s) => localTime(instantOf(s.bookedAt), timezone));
  // two bookings of one day are told apart by the hour
  const sameDay = new Set(booked.map((b) => b.date)).size < booked.length;
  const bookedWhen = ({ date, time }: { date: string; time: string }) =>
    `${dayMonth(date, locale)}${sameDay ? ` ${time}` : ""}`;
  const last = clash.stays.length - 1;
  const mayBe = (s: ClashStay) =>
    !isOurs(s) && !!here && canMove && canBeOneGuest(clash, s, here.bookingId);
  // when a guest over there booked is not known, so nobody was first
  const order = (i: number): string =>
    last === 0 || sites.length > 0
      ? "clash.booked"
      : i === 0
        ? "clash.first"
        : i === last
          ? "clash.last"
          : "clash.booked";
  return (
    <Card
      title={
        clash.kind === "stays"
          ? t("clash.stays", { by: clash.by, nights })
          : t("clash.closed", { nights })
      }
      description={
        clash.kind === "closed"
          ? t("clash.closedLead")
          : sites.length > 0
            ? t("clash.elsewhereLead", { site: listed(sites, locale) })
            : t("clash.staysLead")
      }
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
            key={isOurs(s) ? s.bookingRoomId : s.entryId}
            className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3 text-sm"
            data-testid={isOurs(s) ? undefined : "clash-elsewhere"}
          >
            <span className="flex min-w-0 flex-col gap-1">
              <span className="flex flex-wrap items-center gap-2">
                <Link
                  href={
                    isOurs(s) ? `/reservations/${s.bookingId}` : `/channels/calendars/${s.link.id}`
                  }
                  className="font-semibold hover:underline"
                >
                  {isOurs(s) ? (
                    <bdi>{s.guest?.short ?? words.guest}</bdi>
                  ) : (
                    t("clash.guestThere", { site: s.link.name })
                  )}
                </Link>
                {isOurs(s) ? <Chip size="sm">{channelLabel(s.otaName, words.direct)}</Chip> : null}
              </span>
              <span className="text-xs text-muted">
                <Dotted
                  parts={[
                    stayDates(s.arrivalDate, s.departureDate, locale),
                    placeName(s.propertyTitle, s.roomTypeTitle),
                    t(isOurs(s) ? order(i) : "clash.seen", { when: bookedWhen(booked[i]!) }),
                  ]}
                />
              </span>
            </span>
            {clash.kind === "closed" ? null : !isOurs(s) ? (
              here && mayBe(s) ? (
                <form action={sameGuestAction}>
                  <input type="hidden" name="bookingId" value={here.bookingId} />
                  <input type="hidden" name="propertyId" value={here.propertyId} />
                  <input type="hidden" name="entryId" value={s.entryId} />
                  <SubmitButton variant="outline" size="sm" testId="same-guest">
                    {t("clash.same", { name })}
                  </SubmitButton>
                </form>
              ) : null
            ) : s.bookingRoomId === bookingRoomId ? (
              <Chip size="sm" color="accent">
                {t("clash.thisOne")}
              </Chip>
            ) : (
              <LinkButton
                variant="outline"
                size="sm"
                href={`/reservations/${s.bookingId}/move?room=${s.bookingRoomId}`}
              >
                {t("clash.instead", { name: s.guest?.first ?? words.guest })}
              </LinkButton>
            )}
          </li>
        ))}
      </ul>
      {clash.kind === "stays" && clash.stays.some(mayBe) ? (
        <p className="text-xs text-muted">{t("clash.sameHint", { name })}</p>
      ) : null}
      {clash.kind === "stays" && here && !here.solves ? (
        <p className="text-sm text-warning-soft-foreground">{t("clash.notEnough", { name })}</p>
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
