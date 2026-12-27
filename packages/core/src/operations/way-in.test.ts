import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  codeProblem,
  doorCodesText,
  isRoomNumber,
  dueAtDoor,
  guestCode,
  planCodes,
  type CodeInForce,
  type CodeStep,
  type StayToOpen,
  type WayIn,
} from "./way-in.js";

const april = (from: number, to: number) => ({
  validFrom: `2027-04-${String(from).padStart(2, "0")}T14:00:00.000Z`,
  validTo: `2027-04-${String(to).padStart(2, "0")}T12:00:00.000Z`,
});
const BEFORE = Date.parse("2027-04-01T00:00:00Z");
const way = (w: Partial<WayIn> = {}): WayIn => ({
  unitId: null,
  way: "fixed",
  opens: "door",
  code: "4711",
  digits: 6,
  setter: "office",
  ...w,
});
const stay = (s: Partial<StayToOpen> = {}): StayToOpen => ({
  over: null,
  window: april(10, 14),
  rooms: [{ unitId: "flat", window: april(10, 14) }],
  ...s,
});
const code = (c: Partial<CodeInForce> = {}): CodeInForce => ({
  id: "c1",
  unitId: null,
  madeBy: "fixed",
  opens: "door",
  code: "4711",
  window: april(10, 14),
  setAt: "2027-01-01T00:00:00Z",
  setHours: null,
  ...c,
});
const perGuest = (w: Partial<WayIn> = {}): WayIn => way({ way: "per_guest", code: null, ...w });
const guests = (c: Partial<CodeInForce> = {}): CodeInForce =>
  code({ madeBy: "guest", code: "739154", setHours: april(10, 14), ...c });

/** What a stay has once the steps were taken. */
function after(
  codes: readonly CodeInForce[],
  steps: readonly CodeStep[],
  made: () => string,
  was: readonly CodeInForce[] = [],
): CodeInForce[] {
  const kept = codes.flatMap((c): CodeInForce[] => {
    const step = steps.find((s) => s.do !== "issue" && s.id === c.id);
    if (step?.do === "revoke") return [];
    if (step?.do !== "keep") return [c];
    return [{ ...c, opens: step.opens, window: step.window }];
  });
  const issued = steps.flatMap((s): CodeInForce[] =>
    s.do === "issue"
      ? [
          {
            id: `new-${s.unitId ?? "place"}`,
            unitId: s.unitId,
            madeBy: s.code === null ? "guest" : "fixed",
            opens: s.opens,
            code: s.code ?? made().slice(0, s.digits),
            window: s.window,
            setAt: s.code === null ? null : "2027-01-01T00:00:00Z",
            setHours: null,
          },
        ]
      : [],
  );
  const back = steps.flatMap((s): CodeInForce[] =>
    s.do === "bring_back"
      ? [{ ...was.find((c) => c.id === s.id)!, opens: s.opens, window: s.window }]
      : [],
  );
  return [...issued, ...back, ...kept];
}

describe("the codes of a stay (OPS-15, INV-14)", () => {
  it("nobody has said how guests get in: no code is made up", () => {
    expect(planCodes(stay(), [], [], BEFORE)).toEqual([]);
  });
  it("somebody meets them: no code either, and one from before stops counting", () => {
    const met = [way({ way: "met", code: null })];
    expect(planCodes(stay(), met, [], BEFORE)).toEqual([]);
    expect(planCodes(stay(), met, [code()], BEFORE)).toEqual([
      { do: "revoke", id: "c1", why: "way_changed" },
    ]);
  });
  it("the code of the place, for the hours of the stay", () => {
    expect(planCodes(stay(), [way()], [], BEFORE)).toEqual([
      { do: "issue", unitId: null, opens: "door", window: april(10, 14), code: "4711", digits: 6 },
    ]);
  });
  it("a code of their own is still to be made", () => {
    expect(planCodes(stay(), [perGuest({ digits: 4, opens: "key_box" })], [], BEFORE)).toEqual([
      { do: "issue", unitId: null, opens: "key_box", window: april(10, 14), code: null, digits: 4 },
    ]);
  });
  it("a new code for the place reaches everybody still to come", () => {
    expect(planCodes(stay(), [way({ code: "2580" })], [code()], BEFORE)).toEqual([
      { do: "revoke", id: "c1", why: "code_changed" },
      expect.objectContaining({ do: "issue", code: "2580" }),
    ]);
  });
  it("the front door and the room each have theirs", () => {
    const two = stay({ rooms: [{ unitId: "r3", window: april(10, 12) }] });
    const steps = planCodes(two, [way(), way({ unitId: "r3", code: "33" })], [], BEFORE);
    expect(steps.map((s) => s.do === "issue" && [s.unitId, s.code, s.window])).toEqual([
      [null, "4711", april(10, 14)],
      ["r3", "33", april(10, 12)],
    ]);
  });
  it("another room, another code; the front door stays", () => {
    const moved = stay({ rooms: [{ unitId: "r4", window: april(10, 14) }] });
    const ways = [way(), way({ unitId: "r3", code: "33" }), way({ unitId: "r4", code: "44" })];
    const had = [code({ id: "room", unitId: "r3", code: "33" }), code({ id: "front" })];
    expect(planCodes(moved, ways, had, BEFORE)).toEqual([
      { do: "revoke", id: "room", why: "room_changed" },
      expect.objectContaining({ do: "issue", unitId: "r4", code: "44" }),
    ]);
  });
  it("a cancelled stay and one nobody came for lose every code", () => {
    const had = [code(), code({ id: "c2", unitId: "r3", madeBy: "hand" })];
    for (const over of ["cancelled", "no_show"] as const)
      expect(planCodes(stay({ over }), [way()], had, BEFORE)).toEqual([
        { do: "revoke", id: "c1", why: over },
        { do: "revoke", id: "c2", why: over },
      ]);
  });
  it("new dates keep the code a guest may know, and the lock is told the new ones", () => {
    const later = stay({
      window: april(20, 24),
      rooms: [{ unitId: "flat", window: april(20, 24) }],
    });
    const kept = [{ do: "keep", id: "c1", opens: "door", window: april(20, 24) }];
    expect(planCodes(later, [perGuest()], [guests()], BEFORE)).toEqual(kept);
    expect(dueAtDoor(guests(), april(20, 24))).toBe("hours");
    // a box that knows one code at a time knows no dates, nor does a code that is always the same
    expect(planCodes(later, [way()], [code()], BEFORE)).toEqual(kept);
    expect(dueAtDoor(code(), april(20, 24))).toBeNull();
  });
  it("a code typed for this stay alone is left as it is", () => {
    const own = code({ madeBy: "hand", code: "9000" });
    expect(planCodes(stay(), [way()], [own], BEFORE)).toEqual([]);
    expect(planCodes(stay(), [way({ way: "met", code: null })], [own], BEFORE)).toEqual([]);
  });
  it("another number of digits: codes the door knows already stay, the others are made again", () => {
    const short = [perGuest({ digits: 4 })];
    expect(planCodes(stay(), short, [guests()], BEFORE)).toEqual([]);
    expect(planCodes(stay(), short, [guests({ setAt: null })], BEFORE)).toEqual([
      { do: "revoke", id: "c1", why: "way_changed" },
      expect.objectContaining({ do: "issue", digits: 4 }),
    ]);
  });
  it("a code that has to be typed again, into a lock that wants shorter ones now, is a new one", () => {
    const longer = stay({
      window: april(10, 16),
      rooms: [{ unitId: "flat", window: april(10, 16) }],
    });
    expect(
      planCodes(longer, [perGuest({ digits: 4 })], [guests()], BEFORE).map((s) => s.do),
    ).toEqual(["revoke", "issue"]);
  });
  it("another lock does not know the codes of the one before", () => {
    const steps = planCodes(stay(), [perGuest({ opens: "key_box" })], [guests()], BEFORE);
    expect(steps.map((s) => s.do)).toEqual(["revoke", "issue"]);
  });
  it("codes from before anybody said how guests get in wait until somebody does", () => {
    expect(planCodes(stay(), [], [guests({ setAt: null })], BEFORE)).toEqual([]);
    expect(planCodes(stay(), [way()], [guests({ setAt: null })], BEFORE)).toEqual([
      { do: "revoke", id: "c1", why: "way_changed" },
      expect.objectContaining({ do: "issue", code: "4711" }),
    ]);
  });
  it("somebody who is moved back has the code they had there, not a third one", () => {
    const room = (id: string) => stay({ rooms: [{ unitId: id, window: april(10, 14) }] });
    const ways = [perGuest({ unitId: "r3" }), perGuest({ unitId: "r4" })];
    const r3 = guests({ id: "three", unitId: "r3" });
    const r4 = guests({ id: "four", unitId: "r4", code: "681593", setAt: null, setHours: null });
    expect(planCodes(room("r3"), ways, [r4], BEFORE, [r3])).toEqual([
      { do: "revoke", id: "four", why: "room_changed" },
      { do: "bring_back", id: "three", opens: "door", window: april(10, 14) },
    ]);
    // one typed for this stay comes back as well, whether or not rooms have codes
    const own = code({ id: "own", unitId: "r3", madeBy: "hand", code: "9000" });
    expect(planCodes(room("r3"), [], [], BEFORE, [own]).map((s) => s.do)).toEqual(["bring_back"]);
    // a room that has another lock by now asks for a new one
    const box = [perGuest({ unitId: "r3", opens: "key_box" })];
    expect(planCodes(room("r3"), box, [], BEFORE, [r3]).map((s) => s.do)).toEqual(["issue"]);
  });
  it("a guest moved to another place: a code for the new door, and the old one until that night", () => {
    const until = "2027-04-12T21:59:00.000Z";
    const front = guests({ id: "old", elsewhere: { until } });
    const shorter = { ...front.window, validTo: until };
    const steps = planCodes(stay(), [perGuest()], [front], BEFORE);
    expect(steps).toEqual([
      { do: "keep", id: "old", opens: "door", window: shorter },
      expect.objectContaining({ do: "issue", unitId: null, window: april(10, 14) }),
    ]);
    // the same code of another place is not the code of this one, and asked again nothing is left to do
    const now = [guests({ id: "new" }), { ...front, window: shorter }];
    expect(planCodes(stay(), [perGuest()], now, BEFORE)).toEqual([]);
    // who never slept there has nothing to fetch, and what they had there does not open the new door
    const never = { ...front, elsewhere: { until: null } };
    expect(planCodes(stay(), [perGuest()], [never], BEFORE, [never]).map((s) => s.do)).toEqual([
      "revoke",
      "issue",
    ]);
    // back in the first place its code has the whole stay again
    expect(
      planCodes(stay(), [perGuest()], [guests({ id: "old", window: shorter })], BEFORE),
    ).toEqual([{ do: "keep", id: "old", opens: "door", window: april(10, 14) }]);
    expect(planCodes(stay({ over: "cancelled" }), [perGuest()], [front], BEFORE)).toEqual([
      { do: "revoke", id: "old", why: "cancelled" },
    ]);
  });
  it("a stay that is over gets nothing new", () => {
    expect(planCodes(stay(), [way()], [], Date.parse("2027-04-14T12:00:00Z"))).toEqual([]);
  });

  const day = fc.integer({ min: 2, max: 20 });
  const window = fc
    .tuple(day, fc.integer({ min: 1, max: 9 }))
    .map(([from, nights]) => april(from, from + nights));
  const unit = fc.constantFrom("r1", "r2", "r3");
  const anyWay = fc.record({
    way: fc.constantFrom("fixed" as const, "per_guest" as const, "met" as const),
    opens: fc.constantFrom("door" as const, "key_box" as const),
    digits: fc.integer({ min: 4, max: 8 }),
    setter: fc.constantFrom("office" as const, "cleaner" as const),
    code: fc.constantFrom("4711", "2580"),
  });
  const ways = fc
    .tuple(
      fc.option(anyWay, { nil: undefined }),
      fc.dictionary(unit, anyWay, { maxKeys: 3, noNullPrototype: true }),
    )
    .map(([place, rooms]): WayIn[] => [
      ...(place ? [{ ...place, unitId: null }] : []),
      ...Object.entries(rooms).map(([unitId, w]) => ({ ...w, unitId })),
    ])
    .map((all) => all.map((w) => (w.way === "fixed" ? w : { ...w, code: null })));
  const anyStay = fc.record({
    over: fc.constantFrom(null, null, null, "cancelled" as const, "no_show" as const),
    window,
    rooms: fc.uniqueArray(fc.record({ unitId: fc.option(unit, { nil: null }), window }), {
      minLength: 1,
      maxLength: 3,
      selector: (r) => r.unitId ?? Math.random(),
    }),
  });
  const codes = fc
    .uniqueArray(
      fc.record({
        id: fc.uuid(),
        unitId: fc.option(unit, { nil: null }),
        madeBy: fc.constantFrom("fixed" as const, "guest" as const, "hand" as const),
        opens: fc.constantFrom("door" as const, "key_box" as const),
        code: fc.constantFrom("4711", "2580", "739154"),
        window,
        set: fc.option(fc.option(window, { nil: null }), { nil: undefined }),
        elsewhere: fc.constantFrom(
          null,
          null,
          { until: null },
          { until: "2027-04-09T21:59:00.000Z" },
        ),
      }),
      { maxLength: 5, selector: (c) => c.id },
    )
    .map((all) =>
      all.map(({ set, ...c }): CodeInForce => ({
        ...c,
        setAt: set === undefined ? null : "2027-01-01T00:00:00Z",
        setHours: set ?? null,
      })),
    );

  it("whatever happened: one code for each door, none for any other, and nothing left to do", () => {
    fc.assert(
      fc.property(anyStay, ways, codes, codes, (s, w, had, was) => {
        const now = after(had, planCodes(s, w, had, BEFORE, was), () => "73915482", was);
        expect(planCodes(s, w, now, BEFORE, was)).toEqual([]);
        if (s.over) {
          expect(now).toEqual([]);
          return;
        }
        for (const c of now.filter((x) => x.elsewhere))
          expect(c.window.validTo <= c.elsewhere!.until!).toBe(true);
        const here = now.filter((c) => !c.elsewhere);
        const units = here.map((c) => c.unitId);
        expect(new Set(units).size).toBe(units.length);
        for (const door of w.filter((x) => x.way !== "met"))
          if (door.unitId === null || s.rooms.some((r) => r.unitId === door.unitId))
            expect(units).toContain(door.unitId);
        for (const c of here) {
          if (c.unitId !== null) expect(s.rooms.some((r) => r.unitId === c.unitId)).toBe(true);
          // nobody is told the code of another place
          if (c.madeBy === "fixed") expect(w.find((x) => x.unitId === c.unitId)?.code).toBe(c.code);
        }
      }),
      { numRuns: 300 },
    );
  });
});

describe("what is left to do at the door", () => {
  const at = (validFrom: string, validTo: string) => ({ validFrom, validTo });
  const told = guests({ setHours: at("2027-04-10T14:00:00Z", "2027-04-14T12:00:00Z") });
  it("a code it does not know, whatever the hours", () => {
    expect(dueAtDoor(guests({ setAt: null, setHours: null }), april(10, 14))).toBe("code");
  });
  it("the hours: an hour earlier or a day longer, yes; an hour within them, no", () => {
    expect(dueAtDoor(told, at("2027-04-10T11:00:00Z", "2027-04-14T12:00:00Z"))).toBe("hours");
    expect(dueAtDoor(told, at("2027-04-10T14:00:00Z", "2027-04-14T14:00:00Z"))).toBe("hours");
    // they leave two days sooner: the next guest should not meet them
    expect(dueAtDoor(told, at("2027-04-10T14:00:00Z", "2027-04-12T12:00:00Z"))).toBe("hours");
    expect(dueAtDoor(told, at("2027-04-10T17:00:00Z", "2027-04-14T10:00:00Z"))).toBeNull();
    // a lock that was told no hours opens at any
    expect(dueAtDoor({ ...told, setHours: null }, april(20, 24))).toBeNull();
  });
});

describe("a code for one guest", () => {
  /** Whole numbers from fast-check, as the random source would give them. */
  const from = (numbers: readonly number[]) => {
    let i = 0;
    return (below: number) => numbers[i++ % numbers.length]! % below;
  };
  it("digits 1 to 9, each once, not counted up or down, never starting with 12", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 4, max: 8 }),
        fc.array(fc.nat(), { minLength: 97, maxLength: 97 }),
        (digits, numbers) => {
          const made = guestCode(digits, from(numbers));
          expect(made).toMatch(new RegExp(`^[1-9]{${String(digits)}}$`));
          expect(new Set(made).size).toBe(digits);
          expect(made.startsWith("12")).toBe(false);
          for (const run of [
            "12345678",
            "23456789",
            "98765432",
            "87654321",
            "13579",
            "2468",
            "97531",
            "8642",
          ])
            expect(run.startsWith(made) && made.length === run.length).toBe(false);
        },
      ),
      { numRuns: 200 },
    );
  });
  it("is not one that the door knows already", () => {
    let n = 1;
    const random = (below: number) => {
      n = (n * 48_271) % 2_147_483_647;
      return n % below;
    };
    const taken = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const made = guestCode(4, random, taken);
      expect(taken.has(made)).toBe(false);
      taken.add(made);
    }
  });
});

describe("a code somebody types", () => {
  it("takes what keypads take", () => {
    for (const fine of ["4711", " 4711# ", "C 4711", "19*80", "٤٧١١"])
      expect(codeProblem(fine)).toBeNull();
    expect(codeProblem("  ")).toBe("empty");
    expect(codeProblem("7")).toBe("short");
    expect(codeProblem("4111111111111111")).toBe("long");
    expect(codeProblem("4711 (left)")).toBe("signs");
  });
});

describe("a guest who passes two doors", () => {
  const codes = [
    { code: "4718", opens: "door" as const, room: null },
    { code: "2653", opens: "door" as const, room: "Room 3" },
  ];
  it("reads which code is which", () => {
    expect(doorCodesText(codes.slice(0, 1), "en")).toBe("4718");
    expect(doorCodesText(codes, "en")).toBe("4718 (front door) and 2653 (Room 3)");
    expect(doorCodesText(codes, "de-AT")).toBe("4718 (Haustür) und 2653 (Room 3)");
    expect(doorCodesText(codes, "pl")).toBe("4718 (front door) i 2653 (Room 3)");
    // a bare number beside the code would read like another code
    const numbered = [codes[0]!, { ...codes[1]!, room: "102" }];
    expect(doorCodesText(numbered, "en")).toBe("4718 (front door) and 2653 (room 102)");
    expect(doorCodesText(numbered, "fr")).toBe("4718 (entrée) et 2653 (chambre 102)");
    expect(["102", "2B", "3.1", "A1"].every(isRoomNumber)).toBe(true);
    expect(["Room 3", "Suite Azul", "غرفة 2"].some(isRoomNumber)).toBe(false);
    expect(doorCodesText([], "en")).toBe("");
  });
});
