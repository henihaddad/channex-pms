import { describe, expect, it } from "vitest";
import type { AlertRow } from "@pms/db";
import type { TodayView } from "@/server/today";
import { LOCALES, say } from "@/test/say";
import { needsOf } from "./needs";

type Day = Parameters<typeof needsOf>[0];
const NOW = new Date("2026-12-27T12:00:00Z");
const booking = {
  bookingId: "b1",
  propertyTitle: "Casa Azul",
  channel: "AirBNB",
  arrivalDate: "2026-12-29",
  nights: 3,
};

const owedBack: TodayView["toGiveBack"]["rows"][number] = {
  bookingId: "b2",
  propertyId: "p1",
  reference: "OB-1",
  guest: "Ingrid Larsen",
  property: "Garden Flat",
  channel: "direct",
  arrival: "2027-01-19",
  departure: "2027-01-23",
  amountMinor: 21_950,
  currency: "EUR",
  why: "paid_too_much",
};

const quiet: Day = {
  today: "2026-12-27",
  inbox: { needsReply: 0, breaching: 0 },
  alerts: [],
  toGiveBack: { rows: [], total: 0 },
  queue: {
    unmapped: 0,
    failedCells: 0,
    conflictedCells: 0,
    pendingCells: 0,
    unassignedArrivals: 0,
    breachingMessages: 0,
    unackedRevisions: 0,
    openAlerts: 0,
    expiringCards: 0,
    openDisputes: 0,
  },
  details: {
    anyBooking: true,
    arrivalsFormsDone: 0,
    sameDayChangeovers: 0,
    anyChannel: true,
    lastSyncAt: null,
    oldestBreachingSince: null,
    city: null,
    unmapped: null,
    unassigned: null,
    changeoverNoCleaner: { count: 0, first: null },
    failedPayouts: { count: 0, first: null },
    statementsToReview: { count: 0, first: null },
    stays: new Map(),
  },
};
const everything: Day = {
  ...quiet,
  inbox: { needsReply: 5, breaching: 2 },
  toGiveBack: { rows: [owedBack], total: 1 },
  queue: {
    ...quiet.queue,
    unmapped: 1,
    failedCells: 3,
    conflictedCells: 1,
    unassignedArrivals: 2,
    unackedRevisions: 1,
    expiringCards: 1,
    openDisputes: 1,
  },
  details: {
    ...quiet.details,
    oldestBreachingSince: "2026-12-27T10:00:00Z",
    unmapped: booking,
    unassigned: booking,
    changeoverNoCleaner: {
      count: 1,
      first: { propertyTitle: "Casa Azul", from: "11:00", to: "15:00" },
    },
    failedPayouts: {
      count: 1,
      first: { ownerName: "Rui", amountMinor: 45_000, currency: "EUR", reason: null },
    },
    statementsToReview: {
      count: 1,
      first: {
        statementId: "s1",
        ownerName: "Rui",
        netDueMinor: 90_000,
        currency: "EUR",
        periodFrom: "2026-11-01",
      },
    },
  },
};
let id = 0;
const alert = (type: string, place: string | null, over: Partial<AlertRow> = {}): AlertRow => ({
  id: String(++id),
  propertyId: place,
  propertyTitle: place,
  type,
  key: String(id),
  severity: "warning",
  title: `${type} at ${String(place)}`,
  detail: "detail",
  link: `/channels/${String(id)}`,
  facts: {},
  state: "open",
  raisedOn: "2026-12-27",
  createdAt: "2026-12-27T06:00:00Z",
  ...over,
});
const needs = (d: Partial<TodayView>, locale = "en") =>
  needsOf(
    { ...quiet, ...d },
    say("dashboard.t", locale),
    (a) => ({ title: a.title, detail: a.detail }),
    locale,
    NOW,
  );

describe("what needs a person today", () => {
  it("is empty on a quiet day", () => {
    expect(needs({})).toEqual([]);
  });

  it("puts what is going wrong now first, whatever else is open", () => {
    const rows = needs({
      ...everything,
      alerts: [
        alert("review_score_drop", "Loft"),
        alert("zero_booking_channel", "Loft", { severity: "critical" }),
        alert("double_booking", "Loft", { severity: "critical" }),
      ],
    });
    expect(rows.map((n) => n.key)).toEqual([
      "unmapped",
      "alert-double_booking",
      "breaching",
      "changeover",
      "failedSync",
      "unacked",
      "alert-zero_booking_channel",
      "unassigned",
      "expiringCards",
      "giveBack",
      "payout",
      "alert-review_score_drop",
      "statement",
      "disputes",
    ]);
    const firstCalm = rows.findIndex((n) => !n.urgent);
    expect(rows.slice(firstCalm).some((n) => n.urgent)).toBe(false);
    expect(rows[0]).toMatchObject({
      title: "Airbnb reservation needs a room",
      sub: "Casa Azul · arrives Tue 29 Dec · 3 nights",
    });
    expect(rows.find((n) => n.key === "statement")).toMatchObject({
      title: "November statement for Rui ready",
      href: "/owners/statements/s1",
    });
  });

  it("says to whom money goes back, why, and leads to the place where it is given back", () => {
    const back = (rows: TodayView["toGiveBack"]["rows"], total = rows.length) =>
      needs({ toGiveBack: { rows, total } })[0];
    expect(back([owedBack])).toMatchObject({
      title: "Give €219.50 back to a guest",
      sub: "Ingrid Larsen · Garden Flat",
      href: "/reservations/b2#money",
    });
    expect(back([{ ...owedBack, why: "deposit_in_cash", guest: null }])!.sub).toBe(
      "OB-1 · Garden Flat · deposit, in cash",
    );
    expect(back([owedBack], 4)).toMatchObject({
      title: "4 guests get money back",
      href: "/financials#guests-owe",
    });
    expect(back([])).toBeUndefined();
  });

  it("has one row per kind of alert and names the places", () => {
    const [one] = needs({ alerts: [alert("zero_booking_channel", "Loft")] });
    expect(one).toMatchObject({
      title: "zero_booking_channel at Loft",
      sub: "Loft",
      href: expect.stringMatching(/^\/channels\//) as string,
    });
    const quietChannels = (places: string[]) =>
      needs({ alerts: places.map((p) => alert("zero_booking_channel", p)) })[0]!;
    expect(quietChannels(["A", "B", "C"])).toMatchObject({
      title: "3 channels have gone quiet",
      sub: "A, B and C",
      href: "/alerts",
    });
    expect(quietChannels(["A", "B", "C", "D"]).sub).toBe("A, B and 2 more");
    expect(quietChannels(["A", "A"]).sub).toBe("A");
  });

  it("leaves out an alert that another row or card already stands for", () => {
    expect(
      needs({
        alerts: ["low_occupancy", "sla_breaches", "unacked_bookings"].map((x) => alert(x, "Loft")),
      }),
    ).toEqual([]);
    const sync = [alert("sync_degraded", "Loft")];
    expect(needs({ alerts: sync }).map((n) => n.key)).toEqual(["alert-sync_degraded"]);
    expect(
      needs({ alerts: sync, queue: { ...quiet.queue, failedCells: 1 } }).map((n) => n.key),
    ).toEqual(["failedSync"]);
  });

  it("has its words in every language, for one and for several", () => {
    const kinds = [
      ...["cancellation_spike", "zero_booking_channel", "sync_degraded", "review_score_drop"],
      ...["statement_mismatch", "rate_import_pending", "pickup_behind_stly"],
    ];
    for (const locale of LOCALES)
      for (const day of [
        everything,
        { ...everything, inbox: { needsReply: 5, breaching: 0 } },
        ...(["deposit_in_cash", "deposit_refused"] as const).map((why) => ({
          ...quiet,
          toGiveBack: { rows: [{ ...owedBack, why }], total: 3 },
        })),
        { ...quiet, alerts: kinds.flatMap((k) => ["A", "B", "C", "D"].map((p) => alert(k, p))) },
      ])
        for (const n of needs(day, locale))
          expect(`${n.title} ${n.sub} ${n.cta}`).not.toMatch(/[{}]|undefined|NaN|need\./);
  });
});
