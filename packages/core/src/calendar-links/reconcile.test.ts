import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { LocalDate } from "../shared/local-date.js";
import {
  countsAs,
  emptyCalendar,
  planCalendar,
  type LinkContext,
  type LinkPlan,
  type StayHere,
  type StoredEntry,
} from "./reconcile.js";
import type { CalendarEntry, EntryKind } from "./types.js";

const TODAY = "2026-12-27";
const NOW = "2026-12-27T10:00:00Z";
const entry = (
  from: string,
  to: string,
  kind: EntryKind = "stay",
  summary = "",
): CalendarEntry => ({
  from,
  to,
  kind,
  summary,
});
const stay = (from: string, to: string, o: Partial<StayHere> = {}): StayHere => ({
  id: `${from}/${to}`,
  from,
  to,
  channel: "airbnb",
  typedIn: false,
  madeAt: "2026-12-01T00:00:00Z",
  ...o,
});
const nightsOf = (s: { from: string; to: string }): string[] => {
  const out: string[] = [];
  for (let d = LocalDate.parse(s.from); d.toString() < s.to; d = d.plusDays(1))
    out.push(d.toString());
  return out;
};
const here = (stays: StayHere[] = [], o: Partial<LinkContext> = {}): LinkContext => ({
  today: TODAY,
  now: NOW,
  site: "booking_com",
  rooms: 1,
  stays,
  elsewhere: [],
  full: new Set(stays.flatMap(nightsOf)),
  fetchedAt: null,
  takeClosed: true,
  ...o,
});
/** What the next reading finds stored after a plan was carried out. */
let n = 0;
const after = (plan: LinkPlan, stored: readonly StoredEntry[], at = NOW): StoredEntry[] => [
  ...stored
    .filter((s) => !plan.drop.includes(s.id))
    .map((s) => {
      const k = plan.keep.find((x) => x.id === s.id);
      return k ? { ...s, ...k.entry, id: s.id } : s;
    }),
  ...plan.add.map((e) => ({
    ...e,
    id: `e${String(++n).padStart(6, "0")}`,
    firstSeenAt: at,
  })),
];
const first = (e: CalendarEntry, c: LinkContext) => planCalendar([e], [], c).add[0]!;

describe("a guest on the other site", () => {
  it("closes the nights here", () => {
    expect(first(entry("2027-01-05", "2027-01-09"), here())).toMatchObject({
      outcome: "adds",
      holds: true,
      stayId: null,
    });
  });

  it("clashes with a guest here, and still closes all of their nights", () => {
    const ana = stay("2027-01-07", "2027-01-12");
    expect(first(entry("2027-01-05", "2027-01-09"), here([ana]))).toMatchObject({
      outcome: "clash",
      holds: true,
      stayId: ana.id,
    });
    // leaving on the morning the other one arrives is no clash
    expect(first(entry("2027-01-05", "2027-01-07"), here([ana])).outcome).toBe("adds");
  });

  it("is the stay the host already typed in", () => {
    const typed = stay("2027-01-05", "2027-01-09", { channel: null, typedIn: true });
    // their nights are closed by the stay here, and not a second time
    expect(first(entry("2027-01-05", "2027-01-09"), here([typed]))).toMatchObject({
      outcome: "same",
      holds: false,
      stayId: typed.id,
    });
    // a guest who booked on the own site is somebody else, even for the same nights
    const direct = stay("2027-01-05", "2027-01-09", { channel: null });
    expect(first(entry("2027-01-05", "2027-01-09"), here([direct])).outcome).toBe("clash");
  });

  it("is the same booking when the channel is connected as well", () => {
    const s = stay("2027-01-05", "2027-01-08");
    const airbnb = here([s], { site: "airbnb" });
    expect(first(entry("2027-01-05", "2027-01-08"), airbnb)).toMatchObject({
      outcome: "same",
      holds: false,
    });
    // one night more over there, and the channel has not said so yet: that night closes here
    expect(first(entry("2027-01-05", "2027-01-09"), airbnb)).toMatchObject({
      outcome: "same",
      holds: true,
    });
    expect(first(entry("2027-01-05", "2027-01-09"), here([s], { site: "vrbo" })).outcome).toBe(
      "clash",
    );
  });

  it("stays the same guest once somebody said so, until that stay is gone", () => {
    const ana = stay("2027-01-07", "2027-01-12");
    const read = [entry("2027-01-05", "2027-01-09")];
    const [clash] = after(planCalendar(read, [], here([ana])), []);
    const settled = [{ ...clash!, settled: true }];
    expect(planCalendar(read, settled, here([ana])).keep[0]!.entry).toMatchObject({
      outcome: "same",
      holds: true,
      settled: true,
    });
    const alone = planCalendar(read, settled, here());
    expect(alone.keep[0]).toMatchObject({
      changed: true,
      entry: { outcome: "adds", settled: false },
    });
    // the word was about Ana: whoever takes these nights next is a second guest
    const ben = stay("2027-01-06", "2027-01-08", { madeAt: "2026-12-27T12:00:00Z" });
    for (const stored of [settled, after(alone, settled)])
      expect(planCalendar(read, stored, here([ben])).keep[0]!.entry).toMatchObject({
        outcome: "clash",
        stayId: ben.id,
      });
  });

  it("is one guest with that of another calendar, when somebody said so", () => {
    const read = [entry("2027-01-05", "2027-01-09")];
    const [adds] = after(planCalendar(read, [], here()), []);
    const settled = [{ ...adds!, settled: true }];
    const holidu = { from: "2027-01-05", to: "2027-01-10" };
    expect(planCalendar(read, settled, here([], { elsewhere: [holidu] })).keep[0]).toMatchObject({
      entry: { outcome: "same", holds: false, stayId: null, settled: true },
    });
    expect(planCalendar(read, settled, here()).keep[0]!.entry).toMatchObject({
      outcome: "adds",
      settled: false,
    });
  });

  it("is the copy the host typed in, whoever else wants these nights", () => {
    const typed = stay("2027-01-05", "2027-01-09", { channel: null, typedIn: true });
    const ben = stay("2027-01-04", "2027-01-06");
    expect(first(entry("2027-01-05", "2027-01-09"), here([ben, typed]))).toMatchObject({
      outcome: "same",
      stayId: typed.id,
    });
  });

  it("only takes one of several rooms", () => {
    const full = here([stay("2027-01-05", "2027-01-09")], { rooms: 3 });
    expect(first(entry("2027-01-05", "2027-01-09"), full).outcome).toBe("adds");
  });
});

describe("a site that does not say whether it is a guest", () => {
  const taken = (from: string, to: string) => entry(from, to, "taken", "CLOSED - Not available");

  it("mirrors a stay here when it closed exactly those nights, or more", () => {
    const ana = stay("2027-01-05", "2027-01-09");
    expect(first(taken("2027-01-05", "2027-01-09"), here([ana]))).toMatchObject({
      outcome: "same",
      holds: false,
    });
    expect(first(taken("2027-01-03", "2027-01-12"), here([ana]))).toMatchObject({
      outcome: "adds",
      holds: true,
    });
  });

  it("is somebody else when it takes only a part of a stay", () => {
    const ana = stay("2027-01-05", "2027-01-09");
    for (const [from, to] of [
      ["2027-01-07", "2027-01-11"],
      ["2027-01-06", "2027-01-08"],
      ["2027-01-03", "2027-01-06"],
    ] as const)
      expect(first(taken(from, to), here([ana])).outcome).toBe("clash");
  });

  it("is the guest the host typed in, and stays closed when that copy is taken out again", () => {
    const typed = stay("2027-01-05", "2027-01-09", { channel: null, typedIn: true });
    const read = [taken("2027-01-05", "2027-01-09")];
    for (const known of [[], after(planCalendar(read, [], here()), [])]) {
      const stored = after(planCalendar(read, known, here([typed])), known);
      expect(stored[0]).toMatchObject({ outcome: "same", stayId: typed.id, settled: true });
      expect(planCalendar(read, stored, here()).keep[0]!.entry).toMatchObject({
        outcome: "adds",
        holds: true,
      });
    }
  });

  it("does not take the days that are over for a difference", () => {
    const running = stay("2026-12-20", "2027-01-02");
    expect(first(taken("2026-12-27", "2027-01-02"), here([running])).outcome).toBe("same");
  });

  it("is somebody else when it was there before the stay here was made", () => {
    const read = [taken("2027-01-05", "2027-01-09")];
    const stored = after(planCalendar(read, [], here()), []);
    const late = stay("2027-01-05", "2027-01-09", { madeAt: "2026-12-27T11:00:00Z" });
    const plan = planCalendar(read, stored, here([late], { now: "2026-12-27T11:10:00Z" }));
    expect(plan.keep[0]!.entry).toMatchObject({ outcome: "clash", stayId: late.id });
    // and it does not change its mind at the next reading
    expect(
      planCalendar(read, after(plan, stored), here([late], { now: "2026-12-27T11:20:00Z" }))
        .keep[0],
    ).toMatchObject({ changed: false, entry: { outcome: "clash" } });
  });

  it("opens our nights at once when the stay it mirrored is cancelled, and not for ever", () => {
    const ana = stay("2027-01-05", "2027-01-09");
    const read = [taken("2027-01-05", "2027-01-09")];
    const stored = after(planCalendar(read, [], here([ana])), []);
    const plan = planCalendar(read, stored, here([], { now: "2026-12-28T10:00:00Z" }));
    expect(plan.keep[0]!.entry).toMatchObject({
      outcome: "same",
      holds: false,
      aloneSince: "2026-12-28T10:00:00Z",
    });
    // two days later the site still has them closed: then it has its own reasons
    const later = planCalendar(
      read,
      after(plan, stored),
      here([], { now: "2026-12-30T10:00:00Z", today: "2026-12-30" }),
    );
    expect(later.keep[0]!.entry).toMatchObject({ outcome: "adds", holds: true, aloneSince: null });
  });

  it("waits for a site that has not looked at our calendar since", () => {
    const ana = stay("2027-01-05", "2027-01-09");
    const read = [taken("2027-01-05", "2027-01-09")];
    const stored = after(planCalendar(read, [], here([ana])), []);
    const cancelled = after(planCalendar(read, stored, here()), stored);
    const days = (fetchedAt: string) =>
      planCalendar(read, cancelled, here([], { now: "2027-01-01T10:00:00Z", fetchedAt })).keep[0]!
        .entry.outcome;
    // it shows what it knew before the guest cancelled
    expect(days("2026-12-27T09:00:00Z")).toBe("same");
    expect(days("2026-12-27T14:00:00Z")).toBe("adds");
  });

  it("knows our closed nights again when the calendar has grown by a day", () => {
    // the host lets people book two months ahead: everything after that is closed
    const [mar, apr] = ["2027-03-01", "2027-04-01"];
    const closed = (from: string, to: string) => new Set(nightsOf({ from, to }));
    const stored = after(
      planCalendar([taken(mar, apr)], [], here([], { full: closed(mar, "2027-04-10") })),
      [],
    );
    expect(stored[0]).toMatchObject({ outcome: "same", holds: false });
    // the next day the first of March is open here, and the site shows one night more at the end
    const next = here([], { full: closed("2027-03-02", "2027-04-10") });
    const grown = planCalendar([taken(mar, "2027-04-02")], stored, next);
    expect(grown).toMatchObject({
      drop: [stored[0]!.id],
      add: [{ outcome: "same", holds: false, aloneSince: NOW }],
    });
    // it looks at ours in the end: nothing is left to wait for
    const read = planCalendar([taken("2027-03-02", "2027-04-02")], after(grown, stored), next);
    expect(read.add).toMatchObject([{ outcome: "same", holds: false, aloneSince: null }]);
    // a range with a night that is open here, or a shorter one, may be a guest
    for (const [from, to] of [
      ["2027-02-28", "2027-04-01"],
      ["2027-03-01", "2027-03-05"],
    ] as const)
      expect(planCalendar([taken(from, to)], stored, next).add[0]).toMatchObject({
        outcome: "adds",
        holds: true,
      });
  });

  it("does not call a stay booked into those nights again a double booking", () => {
    const ana = stay("2027-01-05", "2027-01-09");
    const read = [taken("2027-01-05", "2027-01-09")];
    const stored = after(planCalendar(read, [], here([ana])), []);
    const ben = stay("2027-01-06", "2027-01-08", { madeAt: "2026-12-27T12:00:00Z" });
    expect(planCalendar(read, stored, here([ben])).keep[0]!.entry.outcome).toBe("same");
  });
});

describe("nights a site only keeps closed", () => {
  const closed = entry("2027-01-05", "2027-01-20", "closed", "Not available");

  it("are never a guest, and the host decides whether they count here", () => {
    const ana = stay("2027-01-10", "2027-01-25");
    expect(first(closed, here([ana]))).toMatchObject({ outcome: "adds", holds: true });
    expect(first(closed, here([ana], { takeClosed: false }))).toMatchObject({
      outcome: "left",
      holds: false,
    });
  });

  it("follow the host's choice at the next reading", () => {
    const stored = after(planCalendar([closed], [], here([], { takeClosed: false })), []);
    expect(planCalendar([closed], stored, here()).keep[0]!.entry).toMatchObject({
      outcome: "adds",
      holds: true,
    });
  });
});

describe("how an entry counts against the rooms here", () => {
  it("a guest always, what may be one as far as a room is left, and our own nights never twice", () => {
    expect(countsAs("stay", "adds")).toBe("guest");
    expect(countsAs("stay", "clash")).toBe("guest");
    expect(countsAs("taken", "clash")).toBe("guest");
    expect(countsAs("taken", "adds")).toBe("maybe_guest");
    expect(countsAs("closed", "adds")).toBe("closed");
    for (const kind of ["stay", "taken", "closed"] as const)
      expect(countsAs(kind, "same")).toBe("closed");
  });
});

describe("the next reading", () => {
  it("recognises a stay by its nights, and lets go of one that is no longer there", () => {
    const read = [entry("2027-01-05", "2027-01-09"), entry("2027-02-01", "2027-02-03")];
    const stored = after(planCalendar(read, [], here()), []);
    const plan = planCalendar([read[0]!, entry("2027-02-01", "2027-02-04")], stored, here());
    expect(plan.keep.map((k) => k.entry.from)).toEqual(["2027-01-05"]);
    expect(plan.add.map((e) => e.to)).toEqual(["2027-02-04"]);
    expect(plan.drop).toEqual([stored[1]!.id]);
  });

  it("keeps the first night of a stay that has begun, though the site forgets it", () => {
    const stored = after(planCalendar([entry("2026-12-24", "2026-12-30")], [], here()), []);
    const plan = planCalendar([entry("2026-12-27", "2026-12-30")], stored, here());
    expect(plan).toMatchObject({ add: [], drop: [], keep: [{ entry: { from: "2026-12-24" } }] });
  });

  it("leaves stays that are over in the history", () => {
    const over = {
      ...after(planCalendar([entry("2026-12-28", "2026-12-30")], [], here()), [])[0]!,
    };
    const plan = planCalendar([], [over], here([], { today: "2026-12-30" }));
    expect(plan.drop).toEqual([]);
  });

  it("does not believe a calendar that is suddenly empty, for an hour", () => {
    expect(emptyCalendar(4, 0, null, NOW)).toBe("wait");
    expect(emptyCalendar(4, 0, "2026-12-27T09:30:00Z", NOW)).toBe("wait");
    expect(emptyCalendar(4, 0, "2026-12-27T09:00:00Z", NOW)).toBe("believe");
    expect(emptyCalendar(0, 0, null, NOW)).toBe("believe");
    expect(emptyCalendar(4, 1, null, NOW)).toBe("believe");
  });
});

describe("whatever a calendar says", () => {
  const day = LocalDate.parse(TODAY);
  const range = fc
    .tuple(fc.integer({ min: -5, max: 60 }), fc.integer({ min: 1, max: 15 }))
    .map(([a, len]) => ({ from: day.plusDays(a).toString(), to: day.plusDays(a + len).toString() }))
    .filter((r) => r.to > TODAY);
  const entries = fc.array(
    fc
      .tuple(range, fc.constantFrom<EntryKind>("stay", "closed", "taken"))
      .map(([r, kind]) => entry(r.from, r.to, kind)),
    { maxLength: 8 },
  );
  const stays = fc.array(
    fc
      .tuple(
        range,
        fc.boolean(),
        fc.constantFrom("airbnb", "booking_com", null),
        fc.integer({ min: 0, max: 48 }),
      )
      .map(([r, typedIn, channel, h]) =>
        stay(r.from, r.to, {
          typedIn: typedIn && channel === null,
          channel,
          madeAt: new Date(Date.parse(NOW) - 86_400_000 + h * 3_600_000).toISOString(),
        }),
      ),
    { maxLength: 4 },
  );
  const context = fc
    .tuple(stays, fc.boolean(), fc.constantFrom(1, 1, 3))
    .map(([s, takeClosed, rooms]) => here(s, { takeClosed, rooms }));

  it("a night of a guest over there is never open here", () => {
    fc.assert(
      fc.property(entries, entries, context, context, (one, two, c1, c2) => {
        const stored = after(planCalendar(one, [], c1), []);
        const plan = planCalendar(two, stored, c2);
        const judged = [...plan.add, ...plan.keep.map((k) => k.entry)];
        expect(judged).toHaveLength(two.length);
        for (const e of judged) {
          if (e.outcome === "clash") expect(e.holds).toBe(true);
          if (e.kind === "stay" && !e.holds)
            for (const n of nightsOf(e))
              if (n >= TODAY) expect(c2.stays.some((s) => n >= s.from && n < s.to)).toBe(true);
        }
      }),
    );
  });

  it("reading the same calendar twice changes nothing", () => {
    fc.assert(
      fc.property(entries, context, (read, c) => {
        const one = after(planCalendar(read, [], c), []);
        const plan = planCalendar(read, one, c);
        const two = after(plan, one);
        expect({ add: plan.add, drop: plan.drop }).toEqual({ add: [], drop: [] });
        const again = planCalendar(read, two, c);
        expect(again.keep.filter((k) => k.changed)).toEqual([]);
      }),
    );
  });
});
