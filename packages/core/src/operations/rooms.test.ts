import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  checkRoomMoves,
  continueRooms,
  dropOnRoom,
  packLanes,
  roomsForNew,
  type RoomPlan,
  type RoomStay,
} from "./rooms.js";
import { LocalDate } from "../shared/local-date.js";

const stay = (
  id: string,
  unitId: string | null,
  from: string,
  to: string,
  over = {},
): RoomStay => ({
  bookingRoomId: id,
  bookingId: `b-${id}`,
  roomTypeId: "double",
  unitId,
  from,
  to,
  state: "expected",
  locked: false,
  ...over,
});
const units = [
  { id: "r1", roomTypeId: "double", status: "clean" },
  { id: "r2", roomTypeId: "double", status: "dirty" },
  { id: "r3", roomTypeId: "double", status: "out_of_order" },
  { id: "s1", roomTypeId: "suite", status: "clean" },
];
const plan = (stays: RoomStay[], blocks: RoomPlan["blocks"] = []): RoomPlan => ({
  stays,
  units,
  blocks,
});

describe("moving a stay between rooms", () => {
  it("moves into a free room, and a check-out day is free for the next arrival", () => {
    const p = plan([
      stay("ana", "r1", "2027-01-05", "2027-01-08"),
      stay("joao", "r2", "2027-01-08", "2027-01-10"),
    ]);
    expect(dropOnRoom("ana", "r2", p)).toEqual({
      do: "move",
      moves: [{ bookingRoomId: "ana", unitId: "r2" }],
    });
    expect(dropOnRoom("ana", null, p)).toMatchObject({ do: "move" });
    expect(dropOnRoom("ana", "r1", p)).toEqual({ do: "nothing" });
  });

  it("offers a trade when one stay is in the way and both then fit", () => {
    const p = plan([
      stay("ana", "r1", "2027-01-05", "2027-01-08"),
      stay("joao", "r2", "2027-01-06", "2027-01-09"),
    ]);
    const d = dropOnRoom("ana", "r2", p);
    expect(d).toMatchObject({ do: "swap", with: { bookingRoomId: "joao" } });
    expect(d.do === "swap" && checkRoomMoves(d.moves, p)).toEqual([]);
  });

  it("refuses a trade that would put the other guest on top of a third", () => {
    const p = plan([
      stay("ana", "r1", "2027-01-05", "2027-01-08"),
      stay("joao", "r2", "2027-01-06", "2027-01-12"),
      stay("mia", "r1", "2027-01-09", "2027-01-11"),
    ]);
    expect(dropOnRoom("ana", "r2", p)).toMatchObject({
      do: "refuse",
      problem: { kind: "taken", by: "joao", from: "2027-01-06", to: "2027-01-12" },
    });
  });

  it("says why a room cannot take the stay", () => {
    const why = (s: RoomStay, unit: string, blocks: RoomPlan["blocks"] = []) => {
      const d = dropOnRoom(s.bookingRoomId, unit, plan([s], blocks));
      return d.do === "refuse" ? d.problem.kind : d.do;
    };
    const ana = stay("ana", "r1", "2027-01-05", "2027-01-08");
    expect(why(ana, "s1")).toBe("other_type");
    expect(why(ana, "r3")).toBe("out_of_order");
    expect(why(ana, "r2", [{ unitId: "r2", from: "2027-01-07", to: "2027-01-09" }])).toBe(
      "blocked",
    );
    expect(why(ana, "r2", [{ unitId: "r2", from: "2027-01-08", to: "2027-01-09" }])).toBe("move");
    expect(why({ ...ana, locked: true }, "r2")).toBe("locked");
    expect(why({ ...ana, state: "checked_out" }, "r2")).toBe("left");
    expect(why({ ...ana, state: "checked_in" }, "r2")).toBe("move");
    expect(checkRoomMoves([{ bookingRoomId: "nobody", unitId: "r1" }], plan([]))).toEqual([
      { kind: "unknown", bookingRoomId: "nobody" },
    ]);
  });
});

const range = fc
  .tuple(fc.integer({ min: 0, max: 40 }), fc.integer({ min: 1, max: 9 }))
  .map(([a, n]) => {
    const from = LocalDate.parse("2027-01-01").plusDays(a);
    return { from: from.toString(), to: from.plusDays(n).toString() };
  });

describe("whatever is dragged where", () => {
  it("an accepted drop never leaves two guests in one room on one night", () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(range, fc.constantFrom("r1", "r2", null)), { maxLength: 14 }),
        fc.constantFrom("r1", "r2", null),
        (raw, to) => {
          // build a plan with no overlap to start from
          const stays: RoomStay[] = [];
          raw.forEach(([r, u], i) => {
            const clash = stays.some((s) => s.unitId === u && s.from < r.to && r.from < s.to);
            stays.push(stay(`s${String(i)}`, clash ? null : u, r.from, r.to));
          });
          for (const s of stays) {
            const d = dropOnRoom(s.bookingRoomId, to, plan(stays));
            if (d.do !== "move" && d.do !== "swap") continue;
            const moved = new Map(d.moves.map((m) => [m.bookingRoomId, m.unitId]));
            const after = stays.map((x) => ({
              ...x,
              unitId: moved.has(x.bookingRoomId) ? moved.get(x.bookingRoomId)! : x.unitId,
            }));
            for (const a of after)
              for (const b of after)
                if (a !== b && a.unitId !== null && a.unitId === b.unitId)
                  expect(a.from < b.to && b.from < a.to).toBe(false);
          }
        },
      ),
    );
  });

  it("packs waiting stays into rows without overlap and loses none", () => {
    fc.assert(
      fc.property(fc.array(range, { maxLength: 25 }), (items) => {
        const lanes = packLanes(items);
        expect(lanes.flat()).toHaveLength(items.length);
        for (const l of lanes)
          for (let i = 1; i < l.length; i++) expect(l[i - 1]!.to <= l[i]!.from).toBe(true);
        // no more rows than the busiest night needs
        const busiest = Math.max(
          0,
          ...items.map((x) => items.filter((y) => y.from <= x.from && x.from < y.to).length),
        );
        expect(lanes).toHaveLength(busiest);
      }),
    );
  });
});

describe("a changed booking keeps its rooms", () => {
  const was = (id: string, roomTypeId: string, from: string, to: string) => ({
    id,
    roomTypeId,
    from,
    to,
  });
  it("continues the same room when the dates move, and tells an added room apart", () => {
    const before = [was("a", "double", "2027-01-05", "2027-01-08")];
    expect(
      continueRooms(before, [{ roomTypeId: "double", from: "2027-01-05", to: "2027-01-10" }]),
    ).toEqual(["a"]);
    expect(
      continueRooms(before, [
        { roomTypeId: "double", from: "2027-02-01", to: "2027-02-03" },
        { roomTypeId: "double", from: "2027-01-05", to: "2027-01-08" },
      ]),
    ).toEqual([null, "a"]);
  });
  it("never reuses a room for another type, or one room twice", () => {
    const before = [
      was("a", "double", "2027-01-05", "2027-01-08"),
      was("b", "suite", "2027-01-05", "2027-01-08"),
    ];
    expect(
      continueRooms(before, [
        { roomTypeId: "suite", from: "2027-01-06", to: "2027-01-08" },
        { roomTypeId: "suite", from: "2027-01-05", to: "2027-01-09" },
        { roomTypeId: "twin", from: "2027-01-05", to: "2027-01-08" },
      ]),
    ).toEqual(["b", null, null]);
  });
});

describe("roomsForNew", () => {
  const plan: RoomPlan = {
    units: [
      { id: "u1", roomTypeId: "double", status: "clean" },
      { id: "u2", roomTypeId: "double", status: "dirty" },
      { id: "u3", roomTypeId: "double", status: "out_of_order" },
      { id: "u4", roomTypeId: "double", status: "clean" },
      { id: "u5", roomTypeId: "twin", status: "clean" },
    ],
    stays: [
      {
        bookingRoomId: "br1",
        bookingId: "b1",
        roomTypeId: "double",
        unitId: "u1",
        from: "2027-01-04",
        to: "2027-01-06",
        state: "expected",
        locked: false,
      },
    ],
    blocks: [{ unitId: "u4", from: "2027-01-07", to: "2027-01-08" }],
  };
  it("lists the rooms of the type and says which are free on every night", () => {
    expect(
      roomsForNew({ roomTypeId: "double", from: "2027-01-05", to: "2027-01-08" }, plan),
    ).toEqual([
      { unitId: "u1", free: false }, // someone sleeps in it on the first night
      { unitId: "u2", free: true },
      { unitId: "u3", free: false }, // out of order
      { unitId: "u4", free: false }, // blocked on the last night
    ]);
  });
  it("counts a room as free from the morning its guest leaves", () => {
    expect(
      roomsForNew({ roomTypeId: "double", from: "2027-01-06", to: "2027-01-07" }, plan)[0],
    ).toEqual({ unitId: "u1", free: true });
  });
});
