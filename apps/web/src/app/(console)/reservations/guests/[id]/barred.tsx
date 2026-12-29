import { nobodyCame } from "@pms/core";
import type { Barring } from "@pms/db";
import { Dotted } from "@/components/dotted";
import Link from "@/components/link";
import { channelLabel, stayNear } from "@/lib/format";
import type { WayToBlock } from "@/server/guests";
import { nameOf } from "../words";
import { BarGuest, WelcomeGuest } from "./forms";
import type { GuestPart } from "./part";

/** How the channel itself explains it (read on 2026-12-28). */
const EXPLAINED: Record<WayToBlock["channel"], string> = {
  airbnb: "https://www.airbnb.com/help/article/2020",
  booking_com:
    "https://partnerhelp.booking.com/hc/en-us/articles/360001208827-How-do-I-report-issues-about-guest-misconduct-",
};

/**
 * A guest who is not wanted back (spec 08 GST-5): why, who is still coming, and what the host can do
 * where that guest books, because a channel sells the night without asking anybody.
 */
export function Barred({ v, t, locale, on, barring }: GuestPart & { barring: Barring }) {
  const coming = v.stays
    .filter((s) => s.status !== "cancelled" && !nobodyCame(s.stayStates) && s.arrivalDate > v.today)
    .sort((a, b) => a.arrivalDate.localeCompare(b.arrivalDate));
  return (
    <section
      className="flex flex-col gap-3 rounded-card border border-danger/30 bg-danger-soft p-5 text-sm text-danger-soft-foreground"
      aria-labelledby="barred"
      data-testid="guest-barred"
    >
      <div>
        <h2 id="barred" className="font-sans text-base font-bold">
          {t("barred")}
        </h2>
        <p dir="auto" className="mt-1 whitespace-pre-wrap wrap-anywhere">
          {barring.why}
        </p>
        <p className="mt-1 text-xs">
          {barring.saidBy
            ? t("bar.saidBy", { name: barring.saidBy, date: on(barring.since) })
            : t("bar.since", { date: on(barring.since) })}
        </p>
      </div>
      {coming.length > 0 ? (
        <div data-testid="barred-coming">
          <p className="font-semibold">{t("bar.coming", { n: coming.length })}</p>
          <ul className="mt-1 flex flex-col gap-1">
            {coming.map((s) => (
              <li key={s.id}>
                <Link href={`/reservations/${s.id}`} className="font-semibold underline">
                  {stayNear(s.arrivalDate, s.departureDate, v.today, locale)}
                </Link>{" "}
                <Dotted parts={[s.propertyTitle, channelLabel(s.otaName, t("direct"))]} />
              </li>
            ))}
          </ul>
          <p className="mt-1">{t("bar.comingHint")}</p>
        </div>
      ) : null}
      <div>
        <p className="font-semibold">{t("bar.elsewhere")}</p>
        <ul className="mt-1 flex list-disc flex-col gap-1 ps-4.5">
          <li>{t("bar.ownPage")}</li>
          {v.ways.map((w) => (
            <li key={w.channel} data-way={w.channel}>
              {way(w, { v, t, on })}{" "}
              <a
                href={EXPLAINED[w.channel]}
                target="_blank"
                rel="noreferrer"
                className="font-semibold underline"
              >
                {t("bar.explained", { channel: channelLabel(w.channel) })}
              </a>
            </li>
          ))}
        </ul>
      </div>
      {v.can.change ? (
        <div className="flex flex-wrap gap-2 border-t border-danger/20 pt-3">
          <WelcomeGuest id={v.guest.id} name={nameOf(v.guest, t)} />
          <BarGuest key={barring.why} id={v.guest.id} why={barring.why} />
        </div>
      ) : null}
    </section>
  );
}

/** Where they booked, how to keep them away there, and until when that is possible. */
function way(w: WayToBlock, { v, t, on }: Pick<GuestPart, "v" | "t" | "on">): string {
  if (w.channel === "airbnb") return t("bar.airbnb");
  const said = { code: w.reference, from: on(w.from), until: on(w.until) };
  if (w.open) return t("bar.bookingNow", said);
  return t(w.from > v.today ? "bar.bookingLater" : "bar.bookingOver", said);
}
