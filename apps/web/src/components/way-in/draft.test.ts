import { describe, expect, it } from "vitest";
import type { PlaceWays, ShownWay } from "@/server/getting-in";
import {
  codeInWords,
  codesTakenAway,
  draftOf,
  saidOf,
  saidThere,
  troublesOf,
  type Draft,
} from "./draft";

const way = (more: Partial<ShownWay> = {}): ShownWay => ({
  id: "w1",
  unitId: null,
  way: "fixed",
  opens: "key_box",
  codeMasked: "•••8",
  digits: 6,
  setter: "office",
  notes: { en: "Behind the plant pot.", fr: "Derrière le pot." },
  mainLocale: "en",
  staffNote: "Spare key in the office",
  since: "2026-09-01T10:00:00.000Z",
  told: 3,
  ...more,
});
const flat = (own: ShownWay | null = null): PlaceWays => ({
  id: "p1",
  title: "Alfama Loft",
  city: "Lisbon",
  timezone: "Europe/Lisbon",
  photoUrl: null,
  own,
  rooms: [],
});
const hotel = (own: ShownWay | null, rooms: Array<ShownWay | null>): PlaceWays => ({
  ...flat(own),
  id: "p2",
  title: "Casa do Largo",
  rooms: rooms.map((w, i) => ({
    unitId: `u${String(i + 1)}`,
    name: `Room ${String(i + 1)}`,
    way: w && { ...w, unitId: `u${String(i + 1)}` },
  })),
});
const change = (place: PlaceWays, part: Partial<Draft>): Draft => ({
  ...draftOf(place, "en"),
  ...part,
});

describe("what a host says about a place", () => {
  it("starts empty, in the language of whoever writes, and asks for an answer first", () => {
    const draft = draftOf(flat(), "fr");
    expect(draft).toMatchObject({ way: null, code: "", notes: { fr: "" }, main: "fr", digits: 6 });
    expect([...troublesOf(draft, flat())]).toEqual([["way", "missing"]]);
    expect(saidOf(draft, flat())).toEqual({ propertyId: "p1", own: null, rooms: [] });
  });

  it("opened and saved as it is, changes nothing: the code stays covered and stays", () => {
    const place = flat(way());
    expect(troublesOf(draftOf(place, "fr"), place).size).toBe(0);
    expect(saidOf(draftOf(place, "fr"), place)).toEqual({
      propertyId: "p1",
      own: {
        way: "fixed",
        opens: "key_box",
        code: null,
        digits: 6,
        setter: "office",
        notes: { en: "Behind the plant pot.", fr: "Derrière le pot." },
        mainLocale: "en",
        staffNote: "Spare key in the office",
      },
      rooms: [],
    });
  });

  it("takes a code as it is typed, and says what is wrong with one", () => {
    const typed = (code: string) => troublesOf(change(flat(), { way: "fixed", code }), flat());
    expect(typed("").get("code")).toBe("empty");
    expect(typed("4").get("code")).toBe("short");
    expect(typed("4711 then the key sign").get("code")).toBe("long");
    expect(typed("47/11").get("code")).toBe("signs");
    expect(typed(" 4711 ").size).toBe(0);
    expect(saidOf(change(flat(), { way: "fixed", code: " 4711 " }), flat()).own?.code).toBe("4711");
  });

  it("wants to know who opens where somebody does, in any language", () => {
    const met = change(flat(), { way: "met" });
    expect(troublesOf(met, flat()).get("notes")).toBe("missing");
    const said = { ...met, notes: { en: "  ", pt: "A Joana espera à porta." } };
    expect(troublesOf(said, flat()).size).toBe(0);
    expect(saidOf(said, flat()).own?.notes).toEqual({ pt: "A Joana espera à porta." });
  });

  it("finds the code in the words guests read", () => {
    const place = flat(way({ notes: { en: "Behind the pot, 4718." } }));
    expect(codeInWords(change(place, { code: "4718" }))).toBe(true);
    expect(codeInWords(change(place, { code: "4719" }))).toBe(false);
    // one that stays is not known here, and one that is half typed is not looked for
    expect(codeInWords(change(place, { code: null }))).toBe(false);
    expect(codeInWords(change(place, { code: "4" }))).toBe(false);
  });

  it("knows when guests have to be told another code", () => {
    const place = flat(way());
    const gone = (part: Partial<Draft>, at = place) => [...codesTakenAway(change(at, part), at)];
    expect(gone({})).toEqual([]);
    expect(gone({ opens: "door", notes: { en: "New words" } })).toEqual([]);
    // not while it is being typed
    expect(gone({ code: "" })).toEqual([]);
    expect(gone({ code: "5512" })).toEqual([null]);
    expect(gone({ way: "met" })).toEqual([null]);
    const guests = flat(way({ way: "per_guest", codeMasked: null }));
    expect(gone({ setter: "cleaner", digits: 4 }, guests)).toEqual([]);
    expect(gone({ opens: "door" }, guests)).toEqual([null]);
    expect(gone({ way: "met" }, guests)).toEqual([null]);
    expect(gone({ way: "met" }, flat())).toEqual([]);
  });
});

describe("a place with several rooms", () => {
  const place = hotel(way({ way: "met", codeMasked: null }), [way({ opens: "door" }), null, null]);

  it("keeps the codes there are, takes those that are typed, and leaves out the empty ones", () => {
    const draft = draftOf(place, "en");
    expect(draft.rooms).toBe("fixed");
    draft.room["u2"] = { code: "2222", notes: { en: "Upstairs" } };
    expect(saidOf(draft, place).rooms).toMatchObject([
      { unitId: "u1", way: "fixed", code: null },
      { unitId: "u2", way: "fixed", code: "2222", notes: { en: "Upstairs" } },
    ]);
    draft.room["u3"] = { code: "3", notes: {} };
    expect([...troublesOf(draft, place)]).toEqual([["room:u3", "short"]]);
  });

  it("knows whose room gets another code, or none any more", () => {
    const two = hotel(way(), [way(), way(), null]);
    const draft = change(two, { code: null });
    expect(codesTakenAway(draft, two).size).toBe(0);
    draft.room["u1"] = { code: "1111", notes: {} };
    draft.room["u2"] = { code: "", notes: {} };
    draft.room["u3"] = { code: "3333", notes: {} };
    expect([...codesTakenAway(draft, two)]).toEqual(["u1", "u2"]);
    expect([...codesTakenAway(change(two, { rooms: "none" }), two)]).toEqual(["u1", "u2"]);
  });

  it("gives every room a new code for each guest, or none", () => {
    const each = change(place, { rooms: "per_guest", roomSetter: "cleaner", roomDigits: 4 });
    expect(saidOf(each, place).rooms).toHaveLength(3);
    expect(saidOf(each, place).rooms[2]).toMatchObject({
      way: "per_guest",
      code: null,
      digits: 4,
      setter: "cleaner",
    });
    expect(saidOf(change(place, { rooms: "none" }), place).rooms).toEqual([]);
  });

  it("has a front door that knows all its guests at once", () => {
    const draft = change(place, { way: "per_guest", setter: "cleaner" });
    expect(saidOf(draft, place).own?.setter).toBe("office");
  });
});

describe("the same for other places", () => {
  const from = saidOf(
    change(flat(), {
      way: "per_guest",
      setter: "cleaner",
      digits: 5,
      notes: { en: "Right of the door." },
      staff: "Alarm 5533",
    }),
    flat(),
  ).own!;

  it("copies what was ticked and leaves the rest as that place has it", () => {
    const there = saidThere(from, flat(way()), new Set(["way"]));
    expect(there.own).toMatchObject({
      way: "per_guest",
      digits: 5,
      setter: "cleaner",
      notes: { en: "Behind the plant pot.", fr: "Derrière le pot." },
      staffNote: "Spare key in the office",
    });
    const words = saidThere(from, flat(way()), new Set(["notes", "staff"]));
    // its own code stays: null keeps the one there is
    expect(words.own).toMatchObject({
      way: "fixed",
      opens: "key_box",
      code: null,
      notes: { en: "Right of the door." },
      staffNote: "Alarm 5533",
    });
  });

  it("says everything guests need where nobody had said anything", () => {
    const there = saidThere(from, flat(), new Set(["way"]));
    expect(there.own).toMatchObject({
      way: "per_guest",
      notes: { en: "Right of the door." },
      staffNote: null,
    });
  });

  it("does not touch the codes of rooms", () => {
    const place = hotel(null, [way({ opens: "door" }), null]);
    const there = saidThere(from, place, new Set(["way"]));
    expect(there.own?.setter).toBe("office");
    expect(there.rooms).toMatchObject([{ unitId: "u1", way: "fixed", code: null }]);
  });
});
