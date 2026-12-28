"use client";

import { useLocale, useTranslations } from "next-intl";
import { opensOn } from "@pms/core";
import { fmt, keptWhy, onSale, type AvailCell } from "@/components/calendar-shared";
import Link from "@/components/link";
import { dayMonthYear } from "@/lib/format";

/**
 * How many rooms guests can book that night, and beside it the free ones the booking rules keep
 * from them; when nothing is offered, why. The figure is what the channels and the site show, so
 * it is never "3 left" on a night nobody can book.
 */
export function RoomsOnSale({
  cell,
  left,
  className,
}: {
  cell: AvailCell;
  /** The words for a number of rooms, `{n} left`. */
  left: string;
  className?: string;
}) {
  const t = useTranslations("nightCard.kept");
  const why = keptWhy(cell);
  const open = onSale(cell);
  const kept = Math.max(0, cell[1]) - open;
  if (why) return <span className={`text-muted ${className ?? ""}`}>{t(`short.${why}`)}</span>;
  return (
    <span
      className={`${open === 0 ? "font-semibold text-danger" : "text-muted"} ${className ?? ""}`}
    >
      {fmt(left, { n: open })}
      {kept > 0 ? <span className="opacity-70"> +{kept}</span> : null}
    </span>
  );
}

/** Why a free night is not offered to guests, or not everywhere; nothing when it is. */
export function KeptNote({
  cell,
  date,
  windowMonths,
  several,
  propertyId,
  className,
}: {
  cell: AvailCell | undefined;
  date: string;
  windowMonths: number | null;
  /** The type has several rooms: the figures say more than the reason. */
  several: boolean;
  /** Set where a click can follow a link to the rules. */
  propertyId?: string;
  className?: string;
}) {
  const locale = useLocale();
  const t = useTranslations("nightCard.kept");
  if (!cell?.[4] || cell[1] <= 0) return null;
  const why = keptWhy(cell);
  const open = onSale(cell);
  const kept = cell[1] - open;
  const direct = Math.min(open, cell[4].direct ?? 0);
  const words = [
    why === "window" && windowMonths !== null
      ? t("window", { date: dayMonthYear(opensOn(date, windowMonths), locale) })
      : why
        ? t(why === "window" ? "notice" : why)
        : several && kept > 0
          ? t("some", { n: kept, open })
          : null,
    direct > 0 ? t("direct", { n: direct }) : null,
  ].filter(Boolean);
  if (words.length === 0) return null;
  return (
    <p className={className} data-testid="kept-note">
      {words.join(" ")}
      {propertyId ? (
        <>
          {" "}
          <Link
            href={`/calendar/rules?propertyId=${propertyId}`}
            className="font-semibold text-accent underline-offset-2 hover:underline"
          >
            {t("rules")}
          </Link>
        </>
      ) : null}
    </p>
  );
}
