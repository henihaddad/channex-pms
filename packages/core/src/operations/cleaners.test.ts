import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  CLEANER_DAY_MINUTES,
  CLEANER_REACH_KM,
  coveredTowns,
  dayFits,
  dayRoute,
  planCleaners,
  townsWithoutCrew,
  type Cleaner,
  type CleaningJob,
} from "./cleaners.js";
import { haversineKm, travelMinutes } from "./routing.js";

const LISBON = { lat: 38.7139, lng: -9.1334 };
const ALFAMA = { lat: 38.7118, lng: -9.1299 };
const BELEM = { lat: 38.6979, lng: -9.2077 };
const PORTO = { lat: 41.1496, lng: -8.611 };

const job = (id: string, over: Partial<CleaningJob> = {}): CleaningJob => ({
  id,
  date: "2026-12-28",
  propertyId: `p-${id}`,
  unitId: `u-${id}`,
  windowFrom: "11:00",
  windowTo: "14:30",
  minutes: 120,
  town: null,
  ...ALFAMA,
  ...over,
});
const ana: Cleaner = { id: "ana", towns: null, ...LISBON };
const rui: Cleaner = { id: "rui", towns: null, ...LISBON };
const ines: Cleaner = { id: "ines", towns: null, ...PORTO };
const nowhere = { lat: null, lng: null };

describe("planCleaners (OPS-9)", () => {
  it("gives a clean to the person who usually does that unit, not to the nearest one", () => {
    const [s] = planCleaners({
      jobs: [job("a")],
      cleaners: [ana, rui],
      history: [
        { cleanerId: "ana", unitId: "u-z", propertyId: "p-z", times: 40 },
        { cleanerId: "rui", unitId: "u-a", propertyId: "p-a", times: 2 },
      ],
    });
    expect(s).toEqual({
      jobId: "a",
      cleanerId: "rui",
      reason: "usual",
      nobody: null,
      fits: ["rui", "ana"],
    });
  });

  it("shares two cleans at the same hour between two people, because one cannot do both", () => {
    const plan = planCleaners({ jobs: [job("a"), job("b")], cleaners: [ana, rui] });
    expect(new Set(plan.map((p) => p.cleanerId))).toEqual(new Set(["ana", "rui"]));
    expect(plan.every((p) => p.reason === "near")).toBe(true);
  });

  it("never sends the Porto crew to Lisbon, and says so when nobody is left", () => {
    const plan = planCleaners({ jobs: [job("a"), job("b")], cleaners: [ana, ines] });
    expect(plan.map((p) => p.cleanerId)).toEqual(["ana", null]);
    expect(plan[1]).toEqual({
      jobId: "b",
      cleanerId: null,
      reason: null,
      nobody: "full",
      fits: [],
    });
    const [far] = planCleaners({ jobs: [job("a")], cleaners: [ines] });
    expect(far).toMatchObject({ cleanerId: null, nobody: "far" });
    const porto = planCleaners({ jobs: [job("a", PORTO)], cleaners: [ana, ines] });
    expect(porto[0]!.cleanerId).toBe("ines");
  });

  it("counts what a person already has that day", () => {
    const [s] = planCleaners({
      jobs: [job("a")],
      cleaners: [ana, rui],
      taken: [{ ...job("x", { ...BELEM }), cleanerId: "ana" }],
      history: [{ cleanerId: "ana", unitId: "u-a", propertyId: "p-a", times: 9 }],
    });
    expect(s!.cleanerId).toBe("rui");
  });

  it("keeps the rooms of one house together only while the work stays fair", () => {
    const rooms = ["1", "2", "3", "4"].map((id) =>
      job(id, { propertyId: "house", windowTo: "23:59", minutes: 90 }),
    );
    const plan = planCleaners({ jobs: rooms, cleaners: [ana, rui] });
    const each = (id: string) => plan.filter((p) => p.cleanerId === id).length;
    expect([each("ana"), each("rui")]).toEqual([2, 2]);
    expect(plan.some((p) => p.reason === "there")).toBe(true);
  });

  it("works without any position on the map", () => {
    const [s] = planCleaners({
      jobs: [job("a", { lat: null, lng: null })],
      cleaners: [{ id: "me", towns: null, ...nowhere }],
    });
    expect(s).toMatchObject({ cleanerId: "me", reason: "free" });
  });

  it("goes by the towns a crew works in, which need no map", () => {
    const anywhere: Cleaner = { id: "zoe", towns: null, ...nowhere };
    const lisbon: Cleaner = { id: "ana", towns: ["Lisbon"], ...nowhere };
    const at = (id: string, town: string | null) => job(id, { town, ...nowhere });
    const plan = (jobs: CleaningJob[], cleaners: Cleaner[]) =>
      planCleaners({ jobs, cleaners }).map((p) => p.cleanerId);
    expect(plan([at("a", "Porto")], [lisbon])).toEqual([null]);
    expect(plan([at("a", "Porto")], [lisbon, anywhere])).toEqual(["zoe"]);
    expect(plan([at("a", "Lisbon")], [lisbon])).toEqual(["ana"]);
    // an address without a town rules nobody out
    expect(plan([at("a", null)], [lisbon])).toEqual(["ana"]);
    // the towns win over positions: the crew said so themselves
    expect(plan([job("a", { town: "Porto", ...PORTO })], [{ ...ana, towns: ["Porto"] }])).toEqual([
      "ana",
    ]);
  });

  it("does not ask again whoever said that they cannot, and says when that was everybody (CLN-5)", () => {
    const usual = [{ cleanerId: "ana", unitId: "u-a", propertyId: "p-a", times: 9 }];
    const plan = (declined: string[], cleaners = [ana, rui, ines]) =>
      planCleaners({ jobs: [job("a", { declined })], cleaners, history: usual })[0]!;
    expect(plan([]).cleanerId).toBe("ana");
    expect(plan(["ana"])).toMatchObject({ cleanerId: "rui", fits: ["rui"] });
    expect(plan(["ana", "rui"])).toMatchObject({ cleanerId: null, nobody: "no", fits: [] });
    // Porto never could, whoever says what
    expect(plan(["ines"], [ines])).toMatchObject({ nobody: "far" });
  });

  it("does not hand out a clean whose window is shorter than the clean", () => {
    const [s] = planCleaners({ jobs: [job("a", { windowTo: "12:00" })], cleaners: [ana] });
    expect(s!.cleanerId).toBeNull();
  });
});

describe("coveredTowns", () => {
  const towns = ["Lisbon", "São Paulo", "Porto", "Vila Nova de Gaia", "الرياض"];
  it("finds the towns an area names, however it is written", () => {
    expect(coveredTowns("Lisbon, Porto", towns)).toEqual(["Lisbon", "Porto"]);
    expect(coveredTowns("greater LISBON area", towns)).toEqual(["Lisbon"]);
    expect(coveredTowns("Sao Paulo centro", towns)).toEqual(["São Paulo"]);
    expect(coveredTowns("Gaia / Vila Nova de Gaia", towns)).toEqual(["Vila Nova de Gaia"]);
    expect(coveredTowns("شمال الرياض", towns)).toEqual(["الرياض"]);
  });
  it("knows nothing when it names none of them", () => {
    expect(coveredTowns("the old town", towns)).toBeNull();
    expect(coveredTowns("Portobello", towns)).toBeNull();
    expect(coveredTowns("", towns)).toBeNull();
    expect(coveredTowns(null, towns)).toBeNull();
  });
});

describe("townsWithoutCrew", () => {
  const towns = ["Lisbon", "Porto", "Sintra"];
  it("asks somebody in no crew anywhere while there are no crews", () => {
    expect(townsWithoutCrew([], towns)).toBeNull();
  });
  it("asks them where no crew works", () => {
    expect(townsWithoutCrew([["Lisbon"]], towns)).toEqual(["Porto", "Sintra"]);
    expect(townsWithoutCrew([["Lisbon"], ["Porto", "Sintra"]], towns)).toEqual([]);
  });
  it("leaves everything to a crew that works anywhere", () => {
    expect(townsWithoutCrew([["Lisbon"], null], towns)).toEqual([]);
  });
});

describe("dayRoute (OPS-2)", () => {
  it("does what must be ready first, and tells the way in between", () => {
    const stops = dayRoute([
      job("b", { windowTo: "20:00", minutes: 90 }),
      job("a", { ...BELEM, windowTo: "13:30" }),
    ]);
    const way = travelMinutes(ALFAMA, BELEM);
    expect(stops.map((x) => [x.jobId, x.travel, x.late])).toEqual([
      ["a", null, false],
      ["b", way, false],
    ]);
    expect(stops[0]).toMatchObject({ start: "11:00", end: "13:00" });
    expect(stops[1]!.start).toBe(`13:${String(way).padStart(2, "0")}`);
  });
  it("keeps the rooms of one house together when nothing is urgent", () => {
    const room = (id: string) => job(id, { propertyId: "house", windowTo: "23:59", minutes: 60 });
    const far = job("m", { ...BELEM, windowTo: "23:59", minutes: 60 });
    const ids = dayRoute([room("a"), far, room("z")]).map((x) => x.jobId);
    expect(["amz", "zma"]).not.toContain(ids.join(""));
  });
  it("says nothing about the way when a position is unknown, and marks what comes too late", () => {
    const stops = dayRoute([
      job("a", { windowTo: "13:00", lat: null }),
      job("b", { windowTo: "13:00" }),
    ]);
    expect(stops.map((x) => x.travel)).toEqual([null, null]);
    expect(stops.map((x) => x.late)).toEqual([false, true]);
    expect(dayRoute([])).toEqual([]);
  });
});

const hhmm = (m: number) =>
  `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const anyJob = fc
  .record({
    n: fc.integer({ min: 0, max: 999 }),
    day: fc.constantFrom("2026-12-28", "2026-12-29"),
    house: fc.integer({ min: 0, max: 5 }),
    from: fc.integer({ min: 8 * 4, max: 14 * 4 }),
    span: fc.integer({ min: 4, max: 40 }),
    minutes: fc.constantFrom(45, 90, 120),
    lat: fc.double({ min: 38.6, max: 38.8, noNaN: true }),
    lng: fc.double({ min: -9.3, max: -9.1, noNaN: true }),
    far: fc.boolean(),
  })
  .map((r) => ({
    id: `j${String(r.n)}`,
    date: r.day,
    propertyId: `p${String(r.house)}`,
    unitId: `u${String(r.n % 7)}`,
    windowFrom: hhmm(r.from * 15),
    windowTo: hhmm(Math.min(23 * 60 + 59, (r.from + r.span) * 15)),
    minutes: r.minutes,
    town: null,
    // rooms of one property share its position
    lat: r.far ? PORTO.lat : 38.6 + r.house / 40,
    lng: r.far ? PORTO.lng : -9.3 + r.house / 40,
  }));
const jobs = fc.uniqueArray(anyJob, { selector: (j) => j.id, maxLength: 14 });
const people: Cleaner[] = [ana, rui, ines, { id: "zoe", towns: null, ...nowhere }];

/** The rule written a second time, by brute force: some order of the day works. */
function possible(day: readonly CleaningJob[]): boolean {
  const m = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  const go = (
    left: readonly CleaningJob[],
    at: number,
    work: number,
    last?: CleaningJob,
  ): boolean =>
    left.length === 0
      ? work <= CLEANER_DAY_MINUTES
      : left.some((j) => {
          const hop =
            !last || last.propertyId === j.propertyId
              ? 0
              : travelMinutes(last as never, j as never);
          const end = Math.max(at + hop, m(j.windowFrom)) + j.minutes;
          return (
            end <= Math.min(m(j.windowTo), 20 * 60) &&
            go(
              left.filter((x) => x !== j),
              end,
              work + hop + j.minutes,
              j,
            )
          );
        });
  return go(day, 8 * 60, 0);
}

describe("planCleaners, for any day", () => {
  it("answers every clean once, and every suggested day can really be done", () => {
    fc.assert(
      fc.property(jobs, (list) => {
        const plan = planCleaners({ jobs: list, cleaners: people });
        expect(plan.map((p) => p.jobId)).toEqual(list.map((j) => j.id));
        for (const c of people)
          for (const date of new Set(list.map((j) => j.date))) {
            const day = list.filter((j, n) => j.date === date && plan[n]!.cleanerId === c.id);
            expect(possible(day)).toBe(true);
            if (c.lat !== null)
              for (const j of day)
                expect(haversineKm(c as never, j as never)).toBeLessThanOrEqual(CLEANER_REACH_KM);
          }
        for (const p of plan) {
          expect(p.cleanerId).toBe(p.fits[0] ?? null);
          expect(p.reason === null).toBe(p.cleanerId === null);
          expect(p.nobody === null).toBe(p.cleanerId !== null);
        }
      }),
      { numRuns: 150 },
    );
  });

  it("does not depend on the order things arrive in", () => {
    fc.assert(
      fc.property(jobs, fc.integer(), (list, seed) => {
        const mixed = [...list].sort(
          (a, b) =>
            ((a.id.length * seed) % 7) - ((b.id.length * seed) % 7) || b.id.localeCompare(a.id),
        );
        const by = (l: typeof list, who: readonly Cleaner[]) =>
          Object.fromEntries(
            planCleaners({ jobs: l, cleaners: who }).map((p) => [p.jobId, p.cleanerId]),
          );
        expect(by(mixed, [...people].reverse())).toEqual(by(list, people));
      }),
      { numRuns: 100 },
    );
  });

  it("says a day fits exactly when some order of it works", () => {
    fc.assert(
      fc.property(jobs, (list) => {
        const day = list.filter((j) => j.date === "2026-12-28").slice(0, 5);
        expect(dayFits(day)).toBe(possible(day));
      }),
      { numRuns: 200 },
    );
  });

  it("puts every clean of a day in the route once, and none late when that can be", () => {
    fc.assert(
      fc.property(jobs, (list) => {
        const day = list.filter((j) => j.date === "2026-12-28").slice(0, 7);
        const stops = dayRoute(day);
        expect(stops.map((x) => x.jobId).sort()).toEqual(day.map((j) => j.id).sort());
        if (dayFits(day)) expect(stops.some((x) => x.late)).toBe(false);
        // the same day read twice, in another order, is the same route
        expect(dayRoute([...day].reverse())).toEqual(stops);
      }),
      { numRuns: 200 },
    );
  });
});
