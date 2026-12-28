import { getLocale, getTranslations } from "next-intl/server";
import { bookingBalance, stayStatus } from "@pms/core";
import type { GuestWishes, ReservationRow, TodayStay } from "@pms/db";
import Link from "@/components/link";
import { Card, Chip, EmptyState } from "@/components/ui";
import { channelName } from "@/lib/channels";
import { asWritten, dotted, money } from "@/lib/format";
import { guestNames } from "@/server/guest-name";
import { partyWords } from "../reservations/words";

type Stays = { rows: readonly ReservationRow[]; stays: ReadonlyMap<string, TodayStay> };
type Total = { total: number };

/** From here on an arrival is late enough to say so. */
const LATE = "20:00";

/** Who comes today, what they asked for and what is still open for them (spec 11 §11.2). */
export async function Arriving({
  rows,
  stays,
  wishes,
  total,
}: Stays & Total & { wishes: ReadonlyMap<string, GuestWishes> }) {
  const [t, tt, tr, locale] = await Promise.all([
    getTranslations("dashboard"),
    getTranslations("dashboard.t"),
    getTranslations("reservations"),
    getLocale(),
  ]);
  return (
    <Card
      title={t("arrivingToday")}
      data-testid="arriving"
      actions={<All view="arrivals_today" shown={rows.length} total={total} />}
    >
      {rows.length === 0 ? <EmptyState title={t("noArrivalsToday")} className="py-1" /> : null}
      <ul className="-my-1 flex flex-col">
        {rows.map((r) => {
          const x = stays.get(r.id);
          const time = x?.arrivalTime?.slice(0, 5);
          const here = stayStatus(r) === "checked_in";
          const balance = bookingBalance({ ...r, totalMinor: r.totalAmountMinor });
          const { booking = [], form = [] } = wishes.get(r.id) ?? {};
          const asked = [...booking, ...form];
          return (
            <Stay
              key={r.id}
              r={r}
              party={partyWords(r.adults, r.children, tr)}
              asks={asked.length > 0 ? tt("asksFor", { list: asWritten(locale, ...asked) }) : null}
            >
              {here ? (
                <Chip color="success" size="sm">
                  {tr("stayStatus.checked_in")}
                </Chip>
              ) : time ? (
                <Chip size="sm" color={time >= LATE ? "info" : "default"}>
                  {tt(time >= LATE ? "late" : "from", { time })}
                </Chip>
              ) : null}
              {r.mappingState !== "mapped" || r.unassignedRooms > 0 ? (
                <Chip color="warning" size="sm">
                  {t("needsRoomChip")}
                </Chip>
              ) : null}
              {balance.kind === "due" ? (
                <Chip color="warning" size="sm">
                  {tt("due", { amount: money(balance.dueMinor, r.currency, locale) })}
                </Chip>
              ) : null}
              {here || !x?.formDone ? null : (
                <Chip color="success" size="sm">
                  {tt("formDone")}
                </Chip>
              )}
              {here || !x?.codeSent ? null : (
                <Chip color="success" size="sm">
                  {tt("codeSent")}
                </Chip>
              )}
            </Stay>
          );
        })}
      </ul>
    </Card>
  );
}

/** Who goes today, and who cleans after them before the next guest. */
export async function Leaving({ rows, stays, total }: Stays & Total) {
  const [tt, tr] = await Promise.all([
    getTranslations("dashboard.t"),
    getTranslations("reservations"),
  ]);
  if (rows.length === 0) return null;
  return (
    <Card
      title={tt("leaving.title")}
      data-testid="leaving"
      actions={<All view="departures_today" shown={rows.length} total={total} />}
    >
      <ul className="-my-1 flex flex-col">
        {rows.map((r) => {
          const c = stays.get(r.id)?.cleaning;
          return (
            <Stay key={r.id} r={r}>
              {stayStatus(r) === "checked_out" ? (
                <Chip size="sm">{tr("stayStatus.checked_out")}</Chip>
              ) : null}
              {c?.sameDay ? (
                <Chip color="info" size="sm">
                  {tt("leaving.next")}
                </Chip>
              ) : null}
              {c ? <Cleaning c={c} /> : null}
            </Stay>
          );
        })}
      </ul>
    </Card>
  );
}

async function Cleaning({ c }: { c: NonNullable<TodayStay["cleaning"]> }) {
  const tt = await getTranslations("dashboard.t");
  const who = c.who ?? "";
  if (c.state === "done" || c.state === "inspected")
    return (
      <Chip color="success" size="sm">
        {tt("clean.done")}
      </Chip>
    );
  if (c.state === "on_site")
    return (
      <Chip color="accent" size="sm">
        {who ? tt("clean.now", { who }) : tt("clean.nowNobody")}
      </Chip>
    );
  if (c.state === "planned" || !who)
    return (
      <Chip color="warning" size="sm">
        {tt("clean.nobody")}
      </Chip>
    );
  // nobody arrives today: "by midnight" is no deadline
  const time = c.until.slice(0, 5);
  return <Chip size="sm">{time < "23:00" ? tt("clean.by", { who, time }) : who}</Chip>;
}

async function Stay({
  r,
  party,
  asks,
  children,
}: {
  r: ReservationRow;
  party?: string;
  asks?: string | null;
  children: React.ReactNode;
}) {
  const [tt, { named }, locale] = await Promise.all([
    getTranslations("dashboard.t"),
    guestNames(),
    getLocale(),
  ]);
  return (
    <li
      data-testid="today-stay"
      className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b border-border/70 py-3 text-sm last:border-b-0"
    >
      <span className="min-w-0 max-sm:w-full">
        <Link href={`/reservations/${r.id}`} className="font-semibold hover:underline">
          <bdi>{named(r.guestName)}</bdi>
        </Link>
        <span className="block truncate text-xs text-muted">
          {dotted(
            locale,
            r.unitNames && r.unitNames !== r.propertyTitle
              ? `${r.propertyTitle}, ${r.unitNames}`
              : r.propertyTitle,
            channelName(r.otaName, tt("direct")),
            party,
          )}
        </span>
        {asks ? (
          <span className="line-clamp-2 text-xs wrap-anywhere" data-testid="asks-for">
            {asks}
          </span>
        ) : null}
      </span>
      <span className="flex shrink-0 flex-wrap items-center gap-1.5 empty:hidden sm:justify-end">
        {children}
      </span>
    </li>
  );
}

async function All({ view, shown, total }: { view: string; shown: number } & Total) {
  const tt = await getTranslations("dashboard.t");
  if (total <= shown) return null;
  return (
    <Link
      href={`/reservations?view=${view}`}
      className="text-xs font-semibold text-accent hover:underline"
    >
      {tt("allN", { n: total })}
    </Link>
  );
}
