"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import Link from "@/components/link";
import { Button, Chip, cn, DataTable, LinkButton, SubmitButton } from "@/components/ui";
import { doesText, troubleOf } from "@/lib/calendar-links";
import { nightsBetween, stay } from "@/lib/format";
import type { CalendarNights } from "@/server/calendar-links";
import { sameGuestAction } from "./calendars.actions";
import { LinkIds } from "./parts";

const KIND = { stay: "accent", closed: "default", taken: "info" } as const;

/**
 * What is in the calendar of another site, range by range, with what each one does here (spec 06
 * §6.7a): the same rows before the calendar is linked and after. Whoever is booked twice comes first.
 */
export function NightsTable({
  nights,
  site,
  rooms,
  first,
  link = null,
}: {
  nights: readonly CalendarNights[];
  site: string;
  /** How many rooms the listing has. */
  rooms: number;
  /** How many rows stand there before somebody asks for the rest. */
  first: number;
  /** The link they belong to, for whoever may change what they mean. */
  link?: { id: string; propertyId: string } | null;
}) {
  const t = useTranslations("calendarLinks");
  const locale = useLocale();
  const [all, setAll] = useState(false);
  const shown = all ? nights : nights.slice(0, first);
  const more = nights.length - shown.length;
  return (
    <div className="flex flex-col gap-2">
      <DataTable
        cards="phone"
        rowTestId="calendar-range"
        rowKey={(_, i) => shown[i]!.id}
        columns={[
          t("nights.when"),
          t("nights.there", { site }),
          t("nights.here"),
          ...(link ? [{ label: "", align: "end" as const }] : []),
        ]}
        rows={shown.map((n) => [
          <span key="when" className="flex flex-col" data-kind={n.kind} data-outcome={n.outcome}>
            <bdi className="font-semibold tabular-nums">{stay(n.from, n.to, locale)}</bdi>
            <span className="text-xs text-muted">
              {t("nights.count", { n: nightsBetween(n.from, n.to) })}
            </span>
          </span>,
          <span key="there" className="flex min-w-0 items-center gap-2">
            <Chip size="sm" color={KIND[n.kind]}>
              {t(`nights.kind.${n.kind}`)}
            </Chip>
            {/* what the site wrote, which can be a name in any language */}
            <bdi className="min-w-0 truncate text-muted">{n.summary}</bdi>
          </span>,
          <Here key="here" n={n} rooms={rooms} linked={link !== null} />,
          ...(link ? [<WhatToDo key="do" n={n} link={link} />] : []),
        ])}
      />
      {more > 0 ? (
        <Button
          size="sm"
          variant="ghost"
          className="self-start"
          onClick={() => setAll(true)}
          data-testid="more-nights"
        >
          {t("nights.more", { n: more })}
        </Button>
      ) : null}
    </div>
  );
}

function Here({ n, rooms, linked }: { n: CalendarNights; rooms: number; linked: boolean }) {
  const t = useTranslations("calendarLinks");
  const locale = useLocale();
  const does = doesText(n, rooms, t, locale);
  const trouble = troubleOf(n, rooms);
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      {n.same?.guest ? (
        <Link href={`/reservations/${n.same.bookingId}`} className="font-semibold hover:underline">
          {does}
        </Link>
      ) : (
        <span className={cn(trouble ? "font-semibold text-danger" : "text-muted")}>{does}</span>
      )}
      {trouble === "shut" && linked ? (
        <span className="text-xs text-muted">{t("nights.ownBlock")}</span>
      ) : null}
    </span>
  );
}

/** The way out of a double booking, from here: move ours, or say that it is one guest. */
function WhatToDo({ n, link }: { n: CalendarNights; link: { id: string; propertyId: string } }) {
  const t = useTranslations("calendarLinks.nights");
  if (n.double?.kind === "closed")
    return (
      <LinkButton
        size="sm"
        variant="outline"
        href={`/calendar?propertyId=${link.propertyId}&from=${n.double.nights[0]}`}
      >
        {t("openCalendar")}
      </LinkButton>
    );
  // who booked last; the page for moving a stay offers the others as well
  const ours = n.double?.ours.at(-1);
  if (!ours && !n.said) return null;
  const name = ours?.guest?.first ?? t("someGuest");
  return (
    <span className="flex flex-wrap gap-2 sm:justify-end">
      {ours?.bookingRoomId ? (
        <LinkButton
          size="sm"
          variant="outline"
          href={`/reservations/${ours.bookingId}/move?room=${ours.bookingRoomId}`}
        >
          {t("move", { name })}
        </LinkButton>
      ) : null}
      {n.said || ours?.sameRoom ? (
        <form action={sameGuestAction}>
          <LinkIds link={link} />
          <input type="hidden" name="entryId" value={n.id} />
          <input type="hidden" name="bookingId" value={n.said ? "" : ours!.bookingId} />
          <SubmitButton size="sm" variant="ghost" testId={n.said ? "not-same-guest" : "same-guest"}>
            {n.said ? t("notSame") : t("sameGuest", { name })}
          </SubmitButton>
        </form>
      ) : null}
    </span>
  );
}
