"use client";

import { useLocale, useTranslations } from "next-intl";
import Link from "@/components/link";
import { Button } from "@/components/ui";
import { stay } from "@/lib/format";
import type { RoomsNeed } from "@/server/today";

/** The rooms we would give, guest by guest, and the guests no room is free for. */
export function RoomsPanel({
  need,
  onGive,
  busy,
}: {
  need: RoomsNeed;
  onGive: (() => void) | null;
  busy: boolean;
}) {
  const t = useTranslations("today");
  const locale = useLocale();
  const moves = need.places.reduce((n, p) => n + p.moves.length, 0);
  return (
    <div className="flex flex-col gap-4">
      {need.places.map((p) => (
        <section key={p.propertyId} aria-label={p.place}>
          <h4 className="text-xs font-semibold text-muted">
            <bdi>{p.place}</bdi>
          </h4>
          <ul className="mt-1.5 flex flex-col gap-2 text-sm">
            {p.moves.map((m) => (
              <li
                key={m.bookingRoomId}
                className="flex flex-wrap items-baseline justify-between gap-x-4"
                data-testid="room-given"
              >
                <span className="min-w-0">
                  <span className="font-semibold" dir="auto">
                    {m.guest}
                  </span>{" "}
                  <span className="text-[12.5px] text-muted">{stay(m.from, m.to, locale)}</span>
                </span>
                <span className="font-semibold" dir="auto">
                  {m.room}
                </span>
              </li>
            ))}
            {p.left.map((l) => (
              <li
                key={`${l.bookingId}:${l.from}`}
                className="flex flex-wrap items-baseline justify-between gap-x-4"
              >
                <span className="min-w-0">
                  <span className="font-semibold" dir="auto">
                    {l.guest}
                  </span>{" "}
                  <span className="text-[12.5px] text-muted">{stay(l.from, l.to, locale)}</span>
                </span>
                <span className="text-[12.5px] text-warning">
                  {t("rooms.left")}{" "}
                  <Link
                    href={`/calendar?propertyId=${p.propertyId}&from=${l.from}`}
                    className="font-semibold underline"
                  >
                    {t("rooms.calendar")}
                  </Link>
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {need.more > 0 ? (
        <p className="text-[12.5px] text-muted">{t("rooms.more", { n: need.more })}</p>
      ) : null}
      {moves > 0 && onGive ? (
        <div className="flex justify-end">
          <Button size="sm" onClick={onGive} disabled={busy} data-testid="give-rooms">
            {busy ? t("working") : t("rooms.give", { n: moves })}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
