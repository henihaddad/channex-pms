import { ownBooking } from "@pms/core";
import type { ReservationDetail } from "@pms/db";
import type { WayBack } from "@pms/jobs";
import { capital, exactMoney } from "@/lib/format";
import { listWords, nightsWords, stretches } from "@/lib/nights";
import { noShowFee } from "@/server/no-shows";
import { cameAfterAllAction, noShowAction, type ReservationView } from "../reservations.actions";
import { AskFirst, EndStayForm, type EndingMoney, type TellWords } from "./end-stay";
import { endingWords } from "./ending-words";
import { lastDay } from "./tell-words";

type T = (key: string, values?: Record<string, string | number>) => string;

interface AbsenceProps {
  view: ReservationView;
  room: ReservationDetail["rooms"][number];
  money: EndingMoney;
  /** Who is meant. */
  name: string;
  /** Which of several rooms; null when the booking has only this one. */
  place: string | null;
  channel: string;
  /** Beside the room of a booking with several, or as wide as the other actions. */
  size: "sm" | "md";
  t: T;
  locale: string;
}

/**
 * A guest who has not come (spec 08 §8.10; persona: front office): marked as a no-show from their
 * day on, and expected again when they stand at the door after all. Either dialog says first what
 * it does to the nights and to the money. Nothing for a room whose guests are here or still to come.
 */
export function Absence({
  view: v,
  room,
  money,
  name,
  place,
  channel,
  size,
  t,
  locale,
}: AbsenceProps) {
  const { waited, givenUp } = v.absences;
  const d = v.detail;
  const hidden = { bookingId: d.id, propertyId: d.propertyId, bookingRoomId: room.id };
  const nights = room.checkoutDate > v.today ? "nights" : "past";
  const only = place === null ? null : t("onlyThisRoom", { room: place });
  const back = givenUp.get(room.id);
  if (waited.has(room.id)) {
    const ending = waited.get(room.id) ?? null;
    return (
      <EndStayForm
        action={noShowAction}
        hidden={hidden}
        ending={ending}
        money={money}
        words={endingWords({ t, currency: d.currency, channel, locale }, ending, {
          title: t("noShowTitle", { name }),
          effects: said(
            only,
            t(`noShowDoes.${nights === "nights" && bookedTwice(v) ? "nightsBut" : nights}`),
            theirCode(v, room) && t("noShowDoes.code"),
            theirCleaning(v, room) && t("noShowDoes.cleaning"),
            t("noShowDoes.messages"),
            notTold(v, room, place, { t, channel }),
          ),
          trigger: t(size === "md" ? "noShowConfirm" : "noShow"),
          confirm: t("noShowConfirm"),
          pending: t("ending.marking"),
          done: t("ending.marked"),
          fee: t("ending.noShowFee", { currency: d.currency }),
        })}
        tell={tellWords(v, room, ending !== null, { t, channel, locale })}
        locale={locale}
        variant={size === "md" ? "secondary" : "ghost"}
        size={size}
        testId={`no-show-${room.id}`}
        {...(place === null ? {} : { label: t("noShowNamed", { room: place }) })}
      />
    );
  }
  if (!back || back.problem) return null;
  return (
    <AskFirst
      action={cameAfterAllAction}
      hidden={hidden}
      words={{
        title: capital(t("cameAfterAll.title", { name }), locale),
        trigger: t("cameAfterAll.button"),
        warning: back.taken.length > 0 ? takenWords(back.taken, t, locale) : null,
        effects: said(
          only,
          t(`cameAfterAll.${nights}`),
          back.unitTaken && t("cameAfterAll.unit"),
          cleanedAfter(v, room) && t("cameAfterAll.cleaning"),
          back.newCode && t("cameAfterAll.code"),
        ),
        note: moneyWords(back.money, { t, channel, locale }),
        confirm: t("cameAfterAll.confirm"),
        keep: t("cameAfterAll.keep"),
        pending: t("cameAfterAll.doing"),
        done: t("cameAfterAll.done"),
      }}
      size={size}
      {...(size === "md" ? { className: "w-full" } : {})}
      testId={`came-after-all-${room.id}`}
      {...(place === null ? {} : { label: t("cameAfterAll.named", { room: place }) })}
    />
  );
}

const said = (...effects: ReadonlyArray<string | false | null>): string[] =>
  effects.filter((x): x is string => typeof x === "string");

type Room = AbsenceProps["room"];

/** A code that opens their door now, and stops when nobody is expected. */
const theirCode = ({ credentials, detail }: ReservationView, room: Room): boolean =>
  credentials.some(
    (c) =>
      c.revokeAfter === null &&
      (detail.rooms.length === 1 || (c.unitId !== null && c.unitId === room.assignedUnitId)),
  );

/** Another guest has some of the nights, and keeps them. */
const bookedTwice = ({ whereabouts }: ReservationView): boolean =>
  whereabouts.clash?.kind === "stays";

/** Somebody is to clean after them. */
const theirCleaning = ({ tasks, detail }: ReservationView, room: Room): boolean =>
  tasks.some(
    (x) =>
      x.departingBookingId === detail.id &&
      !["done", "inspected"].includes(x.state) &&
      (detail.rooms.length === 1 || x.unitId === room.assignedUnitId),
  );

/** Cleaning is planned for places, not for room types: without a unit there is none yet. */
const cleanedAfter = ({ detail, today }: ReservationView, room: Room): boolean =>
  room.checkoutDate >= today &&
  (detail.propertyKind === "single_unit" || room.assignedUnitId !== null);

/** Nobody else of the booking is here or still waited for: its channel can be told that nobody came. */
const isLast = ({ detail }: ReservationView, room: Room): boolean =>
  detail.rooms.every((r) => r.id === room.id || r.stayState === "no_show");

/** Why the channel does not learn of it: it takes nothing from here, or others of the booking come. */
function notTold(
  v: ReservationView,
  room: Room,
  place: string | null,
  { t, channel }: { t: T; channel: string },
): string | null {
  if (ownBooking(v.detail.otaName)) return null;
  if (!v.talk) return t("tell.deaf", { channel });
  if (v.talk.noShow.whyOnceMissed !== null || isLast(v, room)) return null;
  return t("tell.group", { channel, room: place ?? "" });
}

/** The box that tells the channel in the same go: ticked once the day they were to come is over. */
function tellWords(
  v: ReservationView,
  room: Room,
  collectsHere: boolean,
  { t, channel, locale }: { t: T; channel: string; locale: string },
): TellWords | null {
  const d = v.detail;
  const talk = v.talk?.noShow;
  if (!talk || talk.whyOnceMissed !== null || !isLast(v, room)) return null;
  const tonight = v.today <= d.arrivalDate;
  const until = lastDay(talk.until, { timezone: d.timezone, locale });
  return {
    on: !tonight,
    box: t("tell.box", { channel }),
    yes: said(t("tell.does", { channel }), talk.doubtful && t("tell.doubt", { channel })),
    no: said(tonight && t("tell.tonight"), t("tell.otherwise", { channel, day: until })),
    fee: collectsHere
      ? {
          some: t("tell.fee", { amount: "{amount}" }),
          none: t("tell.free"),
          alreadyMinor: noShowFee(v.folios),
        }
      : null,
    waive: collectsHere ? null : { label: t("tell.waive"), hint: t("tell.waiveHint", { channel }) },
    confirm: t("tell.confirm", { channel }),
  };
}

const takenWords = (nights: string[], t: T, locale: string) =>
  t("cameAfterAll.taken", {
    nights: listWords(
      stretches([...nights].sort((a, b) => a.localeCompare(b))).map((g) => nightsWords(g, locale)),
      locale,
    ),
  });

/** The fee that comes off, and where that leaves the bill. */
function moneyWords(
  m: WayBack["money"],
  { t, channel, locale }: { t: T; channel: string; locale: string },
): string {
  if (!m) return t("cameAfterAll.ota", { channel });
  const cash = (minor: number) => exactMoney(minor, m.currency, locale);
  const left =
    m.owedMinor > 0
      ? t("cameAfterAll.owed", { amount: cash(m.owedMinor) })
      : m.owedMinor < 0
        ? t("cameAfterAll.over", { amount: cash(-m.owedMinor) })
        : t("cameAfterAll.even");
  return m.feeMinor > 0 ? `${t("cameAfterAll.fee", { amount: cash(m.feeMinor) })} ${left}` : left;
}
