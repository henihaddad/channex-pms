"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { WayInChip } from "@/components/doors/way-in-chip";
import { Dotted } from "@/components/dotted";
import Link from "@/components/link";
import { Button, Card, Chip, Segmented, announce, useToast } from "@/components/ui";
import { navIcons } from "@/app/(console)/nav-icons";
import { markStayAction, restoreStayAction } from "@/app/(console)/today.actions";
import { asWritten, channelLabel, comesAt, day, money, nightsBetween } from "@/lib/format";
import type { TodayStay, TodayStays } from "@/server/today";

type Tab = "arriving" | "leaving" | "staying";
const VIEW: Record<Tab, string> = {
  arriving: "arrivals_today",
  leaving: "departures_today",
  staying: "in_stay",
};

/**
 * The guests of the day (spec 11 §11.2a): when they come or go, whether the room, the code and
 * the form are ready for them, and the one press that says they are here or gone.
 */
export function GuestsToday({
  stays,
  today,
  canCheckIn,
}: {
  stays: TodayStays;
  today: string;
  canCheckIn: boolean;
}) {
  const t = useTranslations("today");
  const router = useRouter();
  const [toast, show] = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  // the first list with somebody in it; the reader's own choice from then on
  const first = (["arriving", "leaving", "staying"] as const).find((k) => stays.total[k] > 0);
  const [picked, setPicked] = useState<Tab | null>(null);
  const tab = picked ?? first ?? "arriving";
  const rows = stays[tab];

  const mark = async (s: TodayStay, state: "checked_in" | "checked_out") => {
    setBusy(s.bookingId);
    const at = { propertyId: s.propertyId, bookingId: s.bookingId };
    try {
      const steps = await markStayAction({ ...at, state });
      const text = t(state === "checked_in" ? "stays.arrivedDone" : "stays.leftDone", {
        name: s.guest,
      });
      show({
        text,
        ...(steps.length > 0
          ? {
              action: {
                label: t("undo"),
                run: async () => {
                  try {
                    await restoreStayAction({ ...at, steps });
                    show({ text: t("undone") });
                    router.refresh();
                  } catch {
                    show({ text: t("failed"), error: true });
                  }
                },
              },
            }
          : {}),
      });
      announce(text);
      router.refresh();
    } catch {
      show({ text: t("failed"), error: true });
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card
      title={t("stays.title")}
      data-testid="guests-today"
      actions={
        stays.total[tab] > rows.length ? (
          <Link
            href={`/reservations?view=${VIEW[tab]}`}
            className="text-xs font-semibold text-accent hover:underline"
          >
            {t("stays.all", { n: stays.total[tab] })}
          </Link>
        ) : null
      }
    >
      {toast}
      <Segmented
        label={t("stays.show")}
        value={tab}
        onChange={setPicked}
        size="sm"
        testId="stays-tab"
        options={(["arriving", "leaving", "staying"] as const).map((k) => ({
          value: k,
          label: t(`stays.${k}`, { n: stays.total[k] }),
        }))}
      />
      {rows.length === 0 ? (
        <p className="mt-4 text-sm text-muted">{t(`stays.none.${tab}`)}</p>
      ) : (
        <ul className="mt-1.5 flex flex-col">
          {rows.map((s) => (
            <StayLine
              key={s.bookingId}
              s={s}
              tab={tab}
              today={today}
              canCheckIn={canCheckIn}
              busy={busy === s.bookingId}
              onMark={(state) => void mark(s, state)}
            />
          ))}
        </ul>
      )}
    </Card>
  );
}

function StayLine({
  s,
  tab,
  today,
  canCheckIn,
  busy,
  onMark,
}: {
  s: TodayStay;
  tab: Tab;
  today: string;
  canCheckIn: boolean;
  busy: boolean;
  onMark: (state: "checked_in" | "checked_out") => void;
}) {
  const t = useTranslations("today");
  const locale = useLocale();
  const d = s.detail;
  const units = [...new Set(d?.rooms.flatMap((r) => (r.unit ? [r.unit] : [])) ?? [])];
  const states = d?.rooms.map((r) => r.state) ?? [];
  const all = (x: string) => states.length > 0 && states.every((v) => v === x);
  const here = all("checked_in");
  const gone = all("checked_out");
  const absent = all("no_show");
  const Message = navIcons.inbox;
  return (
    <li
      className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 border-b border-border/70 py-3 last:border-b-0 last:pb-0"
      data-testid="stay-line"
    >
      <div className="min-w-0">
        <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
          <Link
            href={`/reservations/${s.bookingId}`}
            className="font-semibold hover:underline"
            dir="auto"
          >
            {s.guest}
          </Link>
          <Hours s={s} tab={tab} />
        </p>
        <p className="text-[12.5px] leading-snug text-muted">
          <Dotted
            parts={[
              [s.place, ...units.filter((u) => u !== s.place)].join(" · "),
              channelLabel(s.channel, t("direct")),
              t("stays.people", { adults: s.adults, children: s.children }),
              tab === "staying"
                ? t("stays.until", { day: day(s.departureDate, locale) })
                : tab === "arriving"
                  ? t("stays.nights", { n: nightsBetween(s.arrivalDate, s.departureDate) })
                  : null,
            ]}
          />
        </p>
        {tab === "arriving" && s.asksFor.length > 0 ? (
          <p
            className="line-clamp-2 text-[12.5px] leading-snug wrap-anywhere"
            data-testid="asks-for"
          >
            {t("stays.asksFor", { list: asWritten(s.asksFor, locale) })}
          </p>
        ) : null}
      </div>
      <p className="col-span-2 row-start-2 mt-1.5 flex flex-wrap gap-1.5 empty:hidden sm:col-span-1">
        <Ready s={s} tab={tab} settled={gone || absent || (tab !== "leaving" && here)} />
      </p>
      <div className="col-start-2 row-start-1 flex items-center gap-1 sm:row-span-2 sm:gap-2">
        {here && tab !== "leaving" ? <Chip color="success">{t("stays.here")}</Chip> : null}
        {gone ? <Chip>{t("stays.gone")}</Chip> : null}
        {absent ? <Chip color="warning">{t("stays.noShow")}</Chip> : null}
        {canCheckIn && tab === "arriving" && !here && !gone && !absent && s.arrivalDate <= today ? (
          <Button
            variant="secondary"
            size="sm"
            disabled={busy}
            onClick={() => onMark("checked_in")}
            data-testid="mark-arrived"
          >
            {t("stays.arrived")}
          </Button>
        ) : null}
        {canCheckIn && tab === "leaving" && !gone && !absent ? (
          <Button
            variant="secondary"
            size="sm"
            disabled={busy}
            onClick={() => onMark("checked_out")}
            data-testid="mark-left"
          >
            {t("stays.left")}
          </Button>
        ) : null}
        {d?.threadId ? (
          <Link
            href={`/inbox?thread=${d.threadId}`}
            aria-label={t("stays.write", { name: s.guest })}
            title={t("stays.write", { name: s.guest })}
            className="grid h-8 w-8 place-items-center rounded-full text-muted hover:bg-default hover:text-foreground pointer-coarse:h-11 pointer-coarse:w-11 [&_svg]:h-4.5 [&_svg]:w-4.5"
          >
            {Message}
          </Link>
        ) : null}
      </div>
    </li>
  );
}

/** "from 15:00", "13:00 agreed", "comes at 21:30": the hour that counts for this guest. */
function Hours({ s, tab }: { s: TodayStay; tab: Tab }) {
  const t = useTranslations("today");
  const d = s.detail;
  if (!d || tab === "staying") return null;
  const agreed = tab === "arriving" ? d.agreedIn : d.agreedOut;
  const time = tab === "arriving" ? d.checkIn : d.checkOut;
  return (
    <span className="text-[13px] font-medium tabular-nums">
      {t(tab === "arriving" ? "stays.from" : "stays.by", { time })}
      {agreed ? <span className="font-normal text-muted"> {t("stays.agreed")}</span> : null}
      {tab === "arriving" && d.saidArrival && d.saidArrival !== time ? (
        <span className="font-normal text-muted"> · {t("stays.said", comesAt(d.saidArrival))}</span>
      ) : null}
    </span>
  );
}

/** What is ready for them and what is not; nothing more once they are here or gone. */
function Ready({ s, tab, settled }: { s: TodayStay; tab: Tab; settled: boolean }) {
  const t = useTranslations("today");
  const td = useTranslations("doors");
  const locale = useLocale();
  const d = s.detail;
  const due =
    s.balanceMinor > 0 && tab !== "staying" ? (
      <Chip size="sm" color="warning">
        {t("stays.due", { amount: money(s.balanceMinor, s.currency, locale) })}
      </Chip>
    ) : null;
  if (settled || tab === "staying") return due;
  const c = d?.clean;
  return (
    <>
      {s.needsRoom ? (
        <Chip size="sm" color="warning">
          {t("stays.needsRoom")}
        </Chip>
      ) : null}
      {c ? (
        c.state === "done" || c.state === "inspected" ? (
          tab === "arriving" ? (
            <Chip size="sm" color="success">
              {t("stays.clean.ready")}
            </Chip>
          ) : null
        ) : c.state === "on_site" ? (
          <Chip size="sm" color="info">
            {t("stays.clean.now")}
          </Chip>
        ) : c.who ? (
          <Chip size="sm">{t("stays.clean.who", { name: c.who, from: c.from, to: c.to })}</Chip>
        ) : (
          <Chip size="sm" color="warning">
            {t("stays.clean.nobody")}
          </Chip>
        )
      ) : null}
      {/* where nobody has said how guests get in there is nothing to wait for */}
      {tab === "arriving" && d && d.wayIn !== "none" && d.wayIn !== "no_room" ? (
        <WayInChip size="sm" state={d.wayIn} words={td(`state.${d.wayIn}`)} />
      ) : null}
      {tab === "arriving" && d?.formDone ? (
        <Chip size="sm" color="success">
          {t("stays.form")}
        </Chip>
      ) : null}
      {due}
    </>
  );
}
