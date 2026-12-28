import type { StayCalendar } from "@pms/jobs";
import Link from "@/components/link";
import { cn } from "@/components/ui";
import { dayInWords, dayMonth, money, nightsBetween, written } from "@/lib/format";
import { stayRange, type BookT } from "../labels";
import type { WayOut } from "./booking-panel";

const DOW = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

type Night = StayCalendar["days"][number];

/** What a press on a day does: it begins a stay, ends the one that was begun, or nothing. */
type Tap = "arrive" | "leave" | null;

/**
 * What every night costs, and the stay picked on it with two taps (spec 10 §10.3; persona: the
 * guest deciding when to come): the day of arrival, then the day of departure, out of those that
 * can really be booked. Every day is a link, so this works before the page's script has loaded,
 * the browser's "back" undoes a tap, and the address can be sent to whoever comes along.
 */
export function Nights({
  calendar,
  currency,
  arrival,
  departure,
  today,
  cheaper,
  note,
  refused,
  href,
  t,
  locale,
}: {
  calendar: StayCalendar;
  currency: string;
  arrival: string | null;
  departure: string | null;
  today: string;
  /** The place costs more on a booking platform it is listed on. */
  cheaper: boolean;
  /** Said instead of how to pick a stay, when none can be picked for these guests at all. */
  note: string | null;
  /** The chosen stay cannot be booked: why, and what could be instead. */
  refused: { why: string | null; waysOut: WayOut[] } | null;
  /** This page with other dates; `null` takes one out. */
  href: (changes: Record<string, string | null>) => string;
  t: BookT;
  locale: string;
}) {
  const { month, days, firstLeave } = calendar;
  // the second tap is only asked for when the stay that was begun can end somewhere
  const leaving = arrival !== null && departure === null && firstLeave !== null;
  const tapOf = (n: Night): Tap =>
    leaving
      ? n.leave
        ? "leave"
        : n.arrive && n.date < arrival
          ? "arrive"
          : null
      : n.arrive
        ? "arrive"
        : null;
  const next = days.find((n) => n.date.slice(0, 7) > month.slice(0, 7))?.date ?? month;
  const before = new Date(Date.parse(`${month}T00:00:00Z`) - 86_400_000).toISOString();
  const blank = (new Date(`${month}T00:00:00Z`).getUTCDay() + 6) % 7;
  const price = (n: Night) => money(n.priceMinor, currency, locale);
  const oddPrice = days.some((n) => n.priceMinor !== null && !n.arrive && n.date !== arrival);
  return (
    <section aria-labelledby="nightly-title" id="nights" className="scroll-mt-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="nightly-title" className="text-lg font-bold">
          {t("pricesByNight", {
            month: written(new Date(`${month}T00:00:00Z`), { month: "long" }, locale),
          })}
        </h2>
        <span className="flex gap-4 text-[13px]">
          {month > today ? (
            <Link
              href={href({ month: before.slice(0, 7) })}
              className="py-1 text-accent"
              scroll={false}
            >
              <span aria-hidden="true" className="inline-block rtl:-scale-x-100">
                ←
              </span>{" "}
              {t("earlier")}
            </Link>
          ) : null}
          <Link
            href={href({ month: next.slice(0, 7) })}
            className="py-1 text-accent"
            scroll={false}
          >
            {t("later")}{" "}
            <span aria-hidden="true" className="inline-block rtl:-scale-x-100">
              →
            </span>
          </Link>
        </span>
      </div>
      <div
        className="mt-1 text-[13px] leading-relaxed text-muted"
        aria-live="polite"
        data-testid="nights-hint"
      >
        {note !== null ? (
          <p>{note}</p>
        ) : arrival !== null && departure !== null ? (
          <p>
            <strong className="font-semibold text-foreground">
              {t("stayDays.chosen", {
                range: stayRange(arrival, departure, locale),
                nights: nightsBetween(arrival, departure),
              })}
            </strong>{" "}
            {refused ? (
              <>
                {refused.why}{" "}
                {refused.waysOut.map((w) => (
                  <span key={w.lead}>
                    {w.lead}{" "}
                    {w.links.map((l) => (
                      <span key={l.href}>
                        <Link
                          href={l.href}
                          scroll={false}
                          className="font-semibold text-accent underline underline-offset-2"
                        >
                          {l.label}
                        </Link>
                        {" · "}
                      </span>
                    ))}
                  </span>
                ))}
              </>
            ) : null}
            <StartOver href={href({ arrival: null, departure: null })}>
              {t("stayDays.again")}
            </StartOver>
          </p>
        ) : arrival !== null ? (
          <p>
            <strong className="font-semibold text-foreground">
              {t(firstLeave === null ? "stayDays.noStay" : "stayDays.arriving", {
                day: dayInWords(arrival, locale, true),
              })}
            </strong>{" "}
            {firstLeave !== null && nightsBetween(arrival, firstLeave) > 1 ? (
              <>
                {t("stayDays.atLeast", { nights: nightsBetween(arrival, firstLeave) })}{" "}
                <Link
                  href={href({ departure: firstLeave })}
                  scroll={false}
                  className="font-semibold text-accent underline underline-offset-2"
                  data-testid="shortest-stay"
                >
                  {t("stayDays.until", { day: dayInWords(firstLeave, locale, true) })}
                </Link>
                {" · "}
              </>
            ) : null}
            <StartOver href={href({ arrival: null, departure: null })}>
              {t("stayDays.again")}
            </StartOver>
          </p>
        ) : (
          <p>
            <strong className="font-semibold text-foreground">{t("stayDays.start")}</strong>{" "}
            {t("stayDays.taken")} {oddPrice ? t("stayDays.noArrival") : null}{" "}
            {cheaper ? t("stayDays.listed") : null}
          </p>
        )}
      </div>
      <div
        className="mt-3 grid grid-cols-7 gap-1 rounded-2xl border border-border bg-surface p-2 sm:p-3.5"
        data-testid="nightly-prices"
        data-tap={leaving ? "leave" : "arrive"}
      >
        {DOW.map((d) => (
          <span key={d} className="pb-1 text-center text-[11px] text-muted">
            {t(`dow.${d}`)}
          </span>
        ))}
        {Array.from({ length: blank }, (_, i) => (
          <span key={`b${String(i)}`} />
        ))}
        {days.map((n) => {
          const tap = tapOf(n);
          const inStay =
            n.date === arrival ||
            (arrival !== null && departure !== null && n.date > arrival && n.date < departure);
          const end = n.date === departure;
          const name = dayInWords(n.date, locale, true);
          const cls = cn(
            "flex min-h-11 min-w-0 flex-col items-center justify-center gap-0.5 rounded-[10px] py-1.5",
            inStay
              ? refused
                ? "bg-danger-soft text-danger-soft-foreground"
                : "bg-accent text-white"
              : end
                ? refused
                  ? "bg-danger-soft/50 text-danger-soft-foreground"
                  : "bg-accent-soft text-accent-soft-foreground"
                : tap === "leave"
                  ? "text-foreground ring-1 ring-accent ring-inset hover:bg-accent-soft"
                  : tap === "arrive"
                    ? "text-foreground hover:bg-default"
                    : n.priceMinor === null
                      ? "text-muted/50"
                      : "text-muted",
          );
          const body = (
            <>
              <span
                className={cn(
                  "text-[13px] font-semibold",
                  n.date.endsWith("-01") && n.date !== month && "text-[11px] whitespace-nowrap",
                )}
              >
                {n.date.endsWith("-01") && n.date !== month
                  ? dayMonth(n.date, locale)
                  : Number(n.date.slice(8))}
              </span>
              <span className="text-[10px]">{price(n)}</span>
            </>
          );
          if (n.date < today)
            return (
              <span key={n.date} className={cls} aria-hidden="true">
                {body}
              </span>
            );
          if (tap === null || (inStay && tap === "leave"))
            return (
              <span
                key={n.date}
                className={cls}
                data-date={n.date}
                role="img"
                aria-label={
                  inStay || end
                    ? t("stayDays.chosenOn", { day: name })
                    : n.priceMinor === null
                      ? t("stayDays.takenOn", { day: name })
                      : t("stayDays.closedOn", { day: name, price: price(n) })
                }
              >
                {body}
              </span>
            );
          return (
            <Link
              key={n.date}
              href={href(
                tap === "leave"
                  ? { departure: n.date, month: month.slice(0, 7) }
                  : { arrival: n.date, departure: null, month: month.slice(0, 7) },
              )}
              className={cls}
              scroll={false}
              data-date={n.date}
              data-tap={tap}
              aria-current={inStay || end ? "date" : undefined}
              aria-label={
                tap === "leave" && arrival !== null
                  ? t("stayDays.leaveOn", { day: name, nights: nightsBetween(arrival, n.date) })
                  : t("stayDays.arriveOn", { day: name, price: price(n) })
              }
            >
              {body}
            </Link>
          );
        })}
      </div>
    </section>
  );
}

function StartOver({ href, children }: { href: string; children: string }) {
  return (
    <Link
      href={href}
      scroll={false}
      className="whitespace-nowrap text-accent underline underline-offset-2"
      data-testid="other-days"
    >
      {children}
    </Link>
  );
}
