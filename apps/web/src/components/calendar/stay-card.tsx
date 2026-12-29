"use client";

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { RoomMove } from "@pms/core";
import { Alert, Button, Chip, Dialog, LinkButton } from "@/components/ui";
import { channelColour } from "@/lib/channels";
import { channelLabel, comesAt, money, nightsBetween, stay as stayRange } from "@/lib/format";
import type { Stay } from "@/components/calendar-shared";
import { stayCardAction } from "@/app/(console)/calendar/rooms.actions";
import type { StayCard as Card } from "@/server/stay-card";
import { canStillMove, moveHref } from "./model";
import { StayDates, type DatesChanged } from "./stay-dates";
import { RoomPicker } from "./room-picker";

const TONE = {
  expected: "default",
  checked_in: "success",
  checked_out: "default",
  no_show: "danger",
} as const;

/**
 * A stay, opened from its bar: who, when, what is owed, and the moves a drag makes, as fields
 * (WCAG 2.5.7), so nothing on the calendar needs a mouse. The full reservation is one press away.
 */
export function StayCard({
  stay,
  today,
  dates,
  onClose,
  onMoved,
  onDates,
  onChanged,
}: {
  /** The bar that was opened; the rest of the card loads behind it. */
  stay: Stay | null;
  /** The day it is on the calendar around it. */
  today: string;
  /** Opened by a drag to other dates: the card starts on that question. */
  dates?: { from: string; to: string; unitId?: string | undefined } | null;
  onClose: () => void;
  onMoved: (undo: RoomMove[], message: string, propertyId: string) => void;
  onDates: (r: DatesChanged) => void;
  /** Something small changed (the lock): reload the bars. */
  onChanged: () => void;
}) {
  const t = useTranslations("stays");
  const locale = useLocale();
  const [loaded, setLoaded] = useState<{ id: string; card: Card | null } | null>(null);
  const [changing, setChanging] = useState(false);
  const id = stay?.bookingRoomId ?? null;
  const propertyId = stay?.propertyId ?? null;

  const [seen, setSeen] = useState(id);
  if (seen !== id) {
    setSeen(id);
    setChanging(false);
  }

  useEffect(() => {
    if (!id || !propertyId) return;
    let live = true;
    stayCardAction({ propertyId, bookingRoomId: id })
      .then((card) => {
        if (live) setLoaded({ id, card });
      })
      .catch(() => {
        if (live) setLoaded({ id, card: null });
      });
    return () => {
      live = false;
    };
    // new dates are a new total: ask again when the bar changes under the open card
  }, [id, propertyId, stay?.from, stay?.to]);

  const card = loaded?.id === id ? loaded.card : undefined;
  const guest = card?.guest || stay?.guest || t("guest");
  const channel = channelLabel(stay?.otaName, t("direct"));
  const editing = changing || Boolean(dates);

  return (
    <Dialog
      open={stay !== null}
      onClose={onClose}
      placement="side"
      testId="stay-card"
      title={editing && stay ? t("dates.title", { guest }) : guest}
      description={
        editing || !stay ? undefined : (
          <span className="flex flex-wrap items-center gap-2">
            <Chip size="sm" color={TONE[card?.state ?? stay.state]}>
              {t(`state.${card?.state ?? stay.state}`)}
            </Chip>
            <span className="inline-flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className="size-2 rounded-full"
                style={{ background: channelColour(stay.otaName) }}
              />
              {channel}
              {card?.code ? ` · ${card.code}` : ""}
            </span>
          </span>
        )
      }
    >
      {!stay ? null : editing ? (
        <StayDates
          key={`${stay.bookingRoomId}|${dates?.from ?? ""}|${dates?.to ?? ""}`}
          propertyId={stay.propertyId}
          bookingRoomId={stay.bookingRoomId}
          now={{ from: stay.from, to: stay.to }}
          proposed={dates ?? undefined}
          onDone={onDates}
          onCancel={() => (dates ? onClose() : setChanging(false))}
        />
      ) : (
        <>
          <dl className="divide-y divide-border text-sm">
            <div className="flex justify-between gap-6 pb-3">
              <dt className="text-muted">{card?.propertyTitle ?? t("dates.label")}</dt>
              <dd className="text-end font-semibold tabular-nums">
                {stayRange(stay.from, stay.to, locale)}
                <span className="block font-normal text-muted">
                  {t("nights", { n: nightsBetween(stay.from, stay.to) })}
                  {card ? ` · ${t("party", { adults: card.adults, children: card.children })}` : ""}
                </span>
                {card?.expectedAt && card.state === "expected" ? (
                  <span className="block font-normal text-muted">
                    {t("expected", comesAt(card.expectedAt))}
                  </span>
                ) : null}
              </dd>
            </div>
            {card ? (
              <div className="flex justify-between gap-6 pt-3">
                <dt className="text-muted">{t("total")}</dt>
                <dd className="text-end font-semibold tabular-nums">
                  {money(card.totalMinor, card.currency, locale)}
                  <span
                    className={`block font-normal ${card.balance.kind === "due" ? "text-warning-soft-foreground" : "text-muted"}`}
                  >
                    {card.balance.kind === "due"
                      ? t("balance.due", {
                          amount: money(card.balance.dueMinor, card.currency, locale),
                        })
                      : card.balance.kind === "credit"
                        ? t("balance.credit", {
                            amount: money(card.balance.creditMinor, card.currency, locale),
                          })
                        : t(`balance.${card.balance.kind}`)}
                  </span>
                </dd>
              </div>
            ) : null}
          </dl>

          {card === null ? <Alert>{t("failed")}</Alert> : null}
          {card && card.units.length > 1 ? (
            <section className="flex flex-col gap-3 rounded-card border border-border p-4">
              <RoomPicker
                key={card.bookingRoomId}
                propertyId={card.propertyId}
                bookingRoomId={card.bookingRoomId}
                guest={card.guest}
                units={card.units}
                unitId={card.unitId}
                locked={card.locked}
                roomTypeTitle={card.roomTypeTitle}
                onMoved={(undo, message, unitId) => {
                  setLoaded({
                    id: card.bookingRoomId,
                    card: { ...card, unitId, locked: unitId ? card.locked : false },
                  });
                  onMoved(undo, message, card.propertyId);
                }}
                onLocked={(locked) => {
                  setLoaded({ id: card.bookingRoomId, card: { ...card, locked } });
                  onChanged();
                }}
              />
              {card.rooms > 1 ? (
                <p className="text-xs text-muted">{t("oneOf", { n: card.rooms })}</p>
              ) : null}
            </section>
          ) : null}

          {card && card.asksFor.length > 0 ? (
            <section className="text-sm" data-testid="asks-for">
              <h3 className="font-semibold">{t("asksFor")}</h3>
              <ul className="mt-1 flex flex-col gap-1">
                {card.asksFor.map((wish) => (
                  <li key={wish} dir="auto" className="wrap-anywhere">
                    {wish}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {card && card.notes.length > 0 ? (
            <section className="text-sm">
              <h3 className="font-semibold">{t("notes")}</h3>
              <ul className="mt-1.5 flex flex-col gap-1.5">
                {card.notes.map((n, i) => (
                  <li key={i} className="rounded-lg bg-warning-soft px-3 py-2">
                    {n}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <div className="mt-auto flex flex-col gap-2">
            {card && !card.direct && card.state !== "checked_out" ? (
              <p className="text-xs text-muted">{t("channelDates", { channel })}</p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <LinkButton
                href={`/reservations/${stay.bookingId}`}
                variant="primary"
                className="flex-1"
                data-testid="stay-open"
              >
                {t("open")}
              </LinkButton>
              {card?.threadId ? (
                <LinkButton
                  href={`/inbox?thread=${card.threadId}`}
                  variant="secondary"
                  className="flex-1"
                >
                  {t("message", { name: guest.split(" ")[0] ?? guest })}
                </LinkButton>
              ) : null}
              {card?.direct && (card.state === "expected" || card.state === "checked_in") ? (
                <Button
                  variant="secondary"
                  className="flex-1"
                  onClick={() => setChanging(true)}
                  data-testid="stay-change-dates"
                >
                  {t("changeDates")}
                </Button>
              ) : null}
              {canStillMove(stay, today) ? (
                <LinkButton
                  href={moveHref(stay)}
                  variant="secondary"
                  className="flex-1"
                  data-testid="stay-move"
                >
                  {t("move")}
                </LinkButton>
              ) : null}
            </div>
          </div>
        </>
      )}
      {editing ? null : (
        <Button variant="ghost" onClick={onClose} className="self-center">
          {t("close")}
        </Button>
      )}
    </Dialog>
  );
}
