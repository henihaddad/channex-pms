import { getLocale, getTranslations } from "next-intl/server";
import { byCharacter, LocalDate } from "@pms/core";
import { AskCheckIn } from "@/components/ask-check-in";
import { whenText, type SayDesk } from "@/components/check-in-desk-text";
import { stepLabel, type SayCheckIn } from "@/components/check-in-text";
import Link from "@/components/link";
import { MissingGuests } from "@/components/missing-guests";
import { Chip, cn } from "@/components/ui";
import { day } from "@/lib/format";
import type { CheckInDesk, DeskArrival } from "@/server/check-in-desk";
import { BalanceChip, ChannelDot } from "../words";

/** Who comes in the next days, day by day, with whatever each check-in still needs. */
export async function Arrivals({ desk }: { desk: CheckInDesk }) {
  const [t, words, locale] = await Promise.all([
    getTranslations("checkInDesk.arrivals"),
    getTranslations("checkInDesk"),
    getLocale(),
  ]);
  // the same for every one of them, so it is said once
  const leftOut = [...new Set(desk.arrivals.flatMap((r) => r.leftOut))];
  const days = [...new Set(desk.arrivals.map((r) => r.arrivalDate))].sort(byCharacter);
  const tomorrow = LocalDate.parse(desk.today).plusDays(1).toString();
  return (
    <div data-testid="checkin-table">
      {days.length === 0 ? <p className="text-sm text-muted">{t("none")}</p> : null}
      {leftOut.length > 0 ? (
        <p className="mb-5 text-xs text-muted" data-testid="airbnb-left-out">
          {t("leftOut", {
            what: leftOut.map((l) => words(`card.leftOutWhat.${l}`)).join(words("comma")),
          })}{" "}
          <Link
            href="/reservations/check-in/settings#airbnb"
            className="font-semibold text-accent hover:underline"
          >
            {t("leftOutWhy")}
          </Link>
        </p>
      ) : null}
      {days.map((d) => (
        <section key={d} className="mt-5 first:mt-0">
          <h3 className="border-b border-border pb-2 text-sm font-semibold">
            {d === desk.today
              ? t("today", { day: day(d, locale) })
              : d === tomorrow
                ? t("tomorrow", { day: day(d, locale) })
                : day(d, locale)}
          </h3>
          <ul className="divide-y divide-border">
            {desk.arrivals
              .filter((r) => r.arrivalDate === d)
              .map((r) => (
                <Row key={r.bookingId} row={r} now={desk.now} />
              ))}
          </ul>
        </section>
      ))}
      {desk.inHouse.length > 0 ? (
        <details className="mt-5 border-t border-border pt-3" data-testid="in-house">
          <summary className="w-fit cursor-pointer py-1 text-sm font-semibold text-muted hover:text-foreground">
            {t("inHouse", { n: desk.inHouse.length })}
          </summary>
          <ul className="divide-y divide-border">
            {desk.inHouse.map((r) => (
              <Row key={r.bookingId} row={r} now={desk.now} />
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

const CODE_TONE = { held: "warning", sent: "success", ready: "success", none: "default" } as const;

async function Row({ row: r, now }: { row: DeskArrival; now: string }) {
  const [t, desk, tr, steps, locale] = await Promise.all([
    getTranslations("checkInDesk.arrivals"),
    getTranslations("checkInDesk"),
    getTranslations("reservations"),
    getTranslations("checkIn"),
    getLocale(),
  ]);
  const say = desk as unknown as SayDesk;
  return (
    <li
      className="grid gap-x-5 gap-y-2.5 py-3.5 text-sm sm:grid-cols-2 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1.5fr)_minmax(0,1.1fr)_auto] lg:items-start"
      data-testid="arrival-row"
      data-form={r.done ? "done" : "open"}
    >
      <div className="min-w-0">
        <Link href={`/reservations/${r.bookingId}`} className="font-semibold hover:underline">
          <bdi>{r.guestName}</bdi>
        </Link>
        <span className="block text-xs text-muted">
          <bdi>{r.propertyTitle}</bdi>
          {" · "}
          <ChannelDot otaName={r.channel} />
        </span>
        <span className="block text-xs text-muted">
          {r.arrivalTime
            ? t("at", { time: r.arrivalTime })
            : r.arrivalUnknown
              ? t("noTimeYet")
              : t("noTime")}
        </span>
      </div>

      <div className="min-w-0">
        {r.forgotten ? (
          <span className="text-xs text-muted">{t("forgotten")}</span>
        ) : r.steps.length === 0 ? (
          <span className="text-xs text-muted">{t("nothingAsked")}</span>
        ) : r.done ? (
          <Chip size="sm" color="success">
            {t("done")}
          </Chip>
        ) : (
          <ul className="flex flex-wrap gap-1.5" aria-label={t("steps")}>
            {r.steps.map((s) => (
              <li key={s.step}>
                <Chip size="sm" color={s.done ? "success" : "warning"}>
                  <span aria-hidden="true">{s.done ? "✓" : "○"}</span>
                  {stepLabel(s.step, steps as unknown as SayCheckIn)}
                  <span className="sr-only">{s.done ? t("stepDone") : t("stepOpen")}</span>
                </Chip>
              </li>
            ))}
          </ul>
        )}
        <MissingGuests missing={r.missing} t={say} className="mt-1.5" />
      </div>

      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <Chip size="sm" color={CODE_TONE[r.code.state]} data-code={r.code.state}>
          {t(`code.${r.code.state}`, {
            when: r.code.from ? whenText(r.code.from, now, r.timezone, say, locale) : "",
          })}
        </Chip>
        <BalanceChip
          balance={r.balance}
          currency={r.currency}
          otaName={r.channel}
          t={tr as unknown as SayDesk}
          locale={locale}
        />
      </div>

      <div className={cn("flex flex-col items-start gap-1 lg:min-w-32 lg:items-end")}>
        {r.ask ? (
          <AskCheckIn
            guests={[
              {
                bookingId: r.bookingId,
                guestName: r.guestName,
                ask: r.ask,
                first: r.linkSentAt === null,
              },
            ]}
            testId="ask-guest"
          />
        ) : r.askNot === "channel" || r.askNot === "no_address" ? (
          <span className="text-xs text-muted lg:max-w-40 lg:text-end">{t(`not.${r.askNot}`)}</span>
        ) : null}
        {r.linkSentAt && !r.done ? (
          <span className="text-xs text-muted" data-testid="link-sent">
            {t("linkSent", { when: whenText(r.linkSentAt, now, r.timezone, say, locale) })}
          </span>
        ) : null}
      </div>
    </li>
  );
}
