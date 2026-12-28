import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { byCharacter, Id, type AgreementTerms } from "@pms/core";
import {
  DrizzleOperationsRepository,
  DrizzleOwnerHomesRepository,
  DrizzleOwnerRepository,
  saveCombinedParts,
  sql,
} from "@pms/db";
import { openTestHouse, type Listing } from "./house.fixtures.js";
import { bookOwnerStay, giveOwnerStayBack } from "./owner-stays.js";

/**
 * What an owner sees and may do in the portal (spec 17 §17.5, PORT-1, PORT-3). The house: a
 * building with three flats alike, of which Rita owns the first and Tomás the second, and a loft
 * that was Rita's until the end of October and is Tomás's since.
 */
type House = Awaited<ReturnType<typeof openTestHouse>>;
type Building = Listing & { units: string[] };
let h: House;
let building: Building;
let loft: Building;
let rita: string;
let tomas: string;
const RITA_USER = Id.next();
const OCTOBER = { from: "2026-10-01", to: "2026-11-01" };
const AUTUMN = { from: "2026-10-01", to: "2026-12-01" };

const homes = <T>(fn: (r: DrizzleOwnerHomesRepository) => Promise<T>) =>
  h.run((tx) => fn(new DrizzleOwnerHomesRepository(tx, h.ORG)));

const owner = (name: string) =>
  h.run((tx) =>
    new DrizzleOwnerRepository(tx, h.ORG, h.crypto).createOwner({
      type: "individual",
      name,
      email: null,
      phone: null,
      address: {},
      taxId: null,
      locale: "en",
      notes: null,
    }),
  );

const agree = (
  ownerId: string,
  propertyId: string,
  over: Partial<Pick<AgreementTerms, "unitIds" | "effectiveFrom" | "effectiveTo">> = {},
) =>
  h.run((tx) =>
    new DrizzleOwnerRepository(tx, h.ORG, h.crypto).saveAgreement({
      ownerId,
      propertyId,
      unitIds: null,
      model: { kind: "commission_pct", rateBps: 2000 },
      commissionBasis: "gross",
      deductibles: {},
      cleaningFees: { kind: "kept" },
      ownerStays: { kind: "free" },
      ownerStayAllowanceNights: 0,
      payout: { frequency: "monthly", dayOfMonth: 5, minimumMinor: 0, holdBackBps: 0 },
      vat: { onFee: false, rateBps: 0 },
      currency: "EUR",
      effectiveFrom: "2026-01-01",
      effectiveTo: null,
      createdBy: h.MANAGER,
      ...over,
    }),
  );

/** A booking at the desk, put into one flat of the building or left without a room. */
async function stay(at: Building, from: string, to: string, unitId: string | null) {
  h.use(at);
  const id = await h.direct(from, to, { code: false });
  await h.run((tx) =>
    tx.execute(sql`update booking_room set assigned_unit_id = ${unitId} where booking_id = ${id}`),
  );
  return id;
}

async function close(at: Building, unitId: string | null, from: string, to: string) {
  const id = Id.next();
  await h.run((tx) =>
    new DrizzleOperationsRepository(tx, h.ORG).insertBlock({
      id,
      propertyId: at.propertyId,
      roomTypeId: at.roomTypeId,
      unitId,
      dateFrom: from,
      dateTo: to,
      reason: "maintenance",
      reducesAvailability: true,
      createdBy: h.MANAGER,
    }),
  );
  return id;
}

/** Rooms left per night, as the channels are told. */
const left = async (at: Building, from: string, to: string) =>
  (
    await h.query<{ n: number }>(
      sql`select available as n from availability_day where room_type_id = ${at.roomTypeId}
            and date >= ${from} and date < ${to} order by date`,
    )
  ).map((r) => r.n);

beforeAll(async () => {
  h = await openTestHouse("o-homes");
  building = await h.newListing({ flats: 3 });
  loft = await h.newListing();
  rita = (await owner("Rita")).id;
  tomas = (await owner("Tomás")).id;
  await agree(rita, building.propertyId, { unitIds: [building.units[0]!] });
  await agree(tomas, building.propertyId, { unitIds: [building.units[1]!] });
  await agree(rita, loft.propertyId, { effectiveTo: "2026-11-01" });
  await agree(tomas, loft.propertyId, { effectiveFrom: "2026-11-01" });
});
afterAll(() => h.close());

describe("what an owner sees", () => {
  let inRitas: string;
  let inTomass: string;
  let across: string;

  beforeAll(async () => {
    inRitas = await stay(building, "2026-10-05", "2026-10-08", building.units[0]!);
    inTomass = await stay(building, "2026-10-06", "2026-10-10", building.units[1]!);
    await stay(building, "2026-10-12", "2026-10-14", null);
    await stay(loft, "2026-10-12", "2026-10-15", null);
    across = await stay(loft, "2026-10-30", "2026-11-02", null);
    await stay(loft, "2026-11-10", "2026-11-13", null);
  });

  it("is the homes of their agreements: one flat, and a listing as long as it is theirs", async () => {
    const mine = await homes((r) => r.homes(rita));
    expect(mine.map((x) => [x.title.replace(/ \d+/, ""), x.unitId, x.alone, x.until])).toEqual([
      ["Chiado Loft, Flat 1", building.units[0], false, null],
      ["Chiado Loft", loft.units[0], true, "2026-11-01"],
    ]);
    const his = await homes((r) => r.homes(tomas));
    expect(his.map((x) => [x.unitId, x.until])).toEqual([
      [building.units[1], null],
      [loft.units[0], null],
    ]);
  });

  it("is who stays there: not next door, not after it was sold, never more than a first name", async () => {
    const seen = async (id: string) =>
      (await homes((r) => r.stays(id, AUTUMN))).map((s) => `${s.from}..${s.to}`);
    expect(await seen(rita)).toEqual([
      "2026-10-05..2026-10-08",
      "2026-10-12..2026-10-15",
      "2026-10-30..2026-11-02", // over the day it changed hands: both had a night of it
    ]);
    expect(await seen(tomas)).toEqual([
      "2026-10-06..2026-10-10",
      "2026-10-30..2026-11-02",
      "2026-11-10..2026-11-13",
    ]);
    const [first] = await homes((r) => r.stays(rita, OCTOBER));
    expect(first).toMatchObject({ guest: "Marta", channel: "direct", cancelled: false });
    expect(JSON.stringify(first)).not.toMatch(/Reis|email|amount|total/i);
  });

  it("is what is closed in their own home", async () => {
    const mine = await close(building, building.units[0]!, "2026-10-20", "2026-10-22");
    const his = await close(building, building.units[1]!, "2026-10-20", "2026-10-25");
    const seen = (id: string) => homes((r) => r.closures(id, AUTUMN));
    expect(await seen(rita)).toMatchObject([
      { id: mine, from: "2026-10-20", to: "2026-10-22", reason: "maintenance", mine: false },
    ]);
    expect((await seen(tomas)).map((c) => c.id)).toEqual([his]);
    await h.run((tx) =>
      tx.execute(sql`update unit_block set cancelled_at = now() where id in (${mine}, ${his})`),
    );
  });

  it("is their own nights and takings, and as many nights as they had to sell", async () => {
    // 3 nights in the flat, 3 in the loft and 2 of the stay that runs into November
    expect(await homes((r) => r.figures(rita, OCTOBER))).toEqual({
      nightsSold: 8,
      nights: 62,
      takings: [{ currency: "EUR", nights: 8, grossMinor: 80_000 }],
    });
    expect(await homes((r) => r.figures(tomas, OCTOBER))).toMatchObject({
      nightsSold: 4,
      nights: 31,
    });
    // November: the loft is no longer hers
    const november = { from: "2026-11-01", to: "2026-12-01" };
    expect(await homes((r) => r.figures(rita, november))).toMatchObject({
      nightsSold: 0,
      nights: 30,
    });
    expect(await homes((r) => r.figures(tomas, november))).toMatchObject({
      nightsSold: 4,
      nights: 60,
    });
  });

  it("is what was wrong in their home, and what they reported themselves", async () => {
    const issue = (unitId: string | null, description: string, by: string) =>
      h.run((tx) =>
        new DrizzleOperationsRepository(tx, h.ORG).insertIssue({
          id: Id.next(),
          propertyId: building.propertyId,
          unitId,
          reportedBy: by,
          reportedVia: by === RITA_USER ? "owner" : "staff",
          severity: "normal",
          category: "general",
          description,
        }),
      );
    await issue(building.units[0]!, "Rita's tap drips", h.MANAGER);
    await issue(building.units[1]!, "The lock next door", h.MANAGER);
    await issue(null, "The lift", h.MANAGER);
    await issue(null, "Light in the hall", RITA_USER);
    const seen = (await homes((r) => r.issues(rita, RITA_USER))).map((i) => i.description);
    expect([...seen].sort(byCharacter)).toEqual(["Light in the hall", "Rita's tap drips"]);
  });

  it("is what guests wrote about their home, once Airbnb shows it", async () => {
    const review = (propertyId: string, bookingId: string | null, body: string, hidden = false) =>
      h.run((tx) =>
        tx.execute(sql`insert into review (id, org_id, property_id, provider_review_id, booking_id, ota, rating, body, inserted_at, hidden)
          values (${Id.next()}, ${h.ORG}, ${propertyId}, ${body}, ${bookingId}, 'airbnb', 9, ${body}, '2026-11-20T10:00:00Z', ${hidden})`),
      );
    await review(building.propertyId, inRitas, "Lovely flat");
    await review(building.propertyId, inTomass, "Noisy flat");
    await review(building.propertyId, null, "Which flat was it?");
    await review(building.propertyId, inRitas, "Not to be read yet", true);
    await review(loft.propertyId, across, "Great loft");
    const seen = async (id: string) =>
      (await homes((r) => r.reviews(id))).map((x) => x.body).sort(byCharacter);
    expect(await seen(rita)).toEqual(["Great loft", "Lovely flat"]);
    expect(await seen(tomas)).toEqual(["Great loft", "Noisy flat"]);
  });
});

describe("nights an owner keeps", () => {
  const TODAY = "2026-10-01";
  const nowMs = () => h.clock.now().epochMilliseconds;
  const keep = (ownerId: string, at: Building, unitId: string, from: string, to: string) =>
    h.run((tx) =>
      bookOwnerStay(tx, h.ORG, {
        ownerId,
        home: { propertyId: at.propertyId, roomTypeId: at.roomTypeId, unitId },
        from,
        to,
        note: "",
        by: h.MANAGER,
        nowMs: nowMs(),
      }),
    );
  const back = (ownerId: string, id: string, today = TODAY, at = building) =>
    h.run((tx) =>
      giveOwnerStayBack(tx, h.ORG, {
        ownerId,
        id,
        propertyId: at.propertyId,
        today,
        nowMs: nowMs(),
      }),
    );
  const kept = async (r: { id: string } | "taken"): Promise<string> => {
    if (r === "taken") throw new Error("taken");
    const [b] = await h.query<{ unit: string }>(
      sql`select unit_id as unit from unit_block where id = ${r.id}`,
    );
    return b!.unit;
  };

  it("close their own flat, not the first one of the building, and can be given back", async () => {
    const first = await keep(tomas, building, building.units[1]!, "2026-11-20", "2026-11-23");
    expect(await kept(first)).toBe(building.units[1]);
    expect(await left(building, "2026-11-19", "2026-11-24")).toEqual([3, 2, 2, 2, 3]);
    const { id } = first as { id: string };
    expect(await homes((r) => r.closures(tomas, AUTUMN))).toMatchObject([{ id, mine: true }]);
    expect(await homes((r) => r.closures(rita, AUTUMN))).toEqual([]);
    // the neighbour cannot open it again
    expect(await back(rita, id)).toBeNull();
    expect(await back(tomas, id)).toEqual({ from: "2026-11-20", to: "2026-11-23" });
    expect(await left(building, "2026-11-19", "2026-11-24")).toEqual([3, 3, 3, 3, 3]);
    expect(await back(tomas, id)).toBeNull();
  });

  it("are refused when a guest has the flat, whatever is free next door, and the other way round", async () => {
    await stay(building, "2026-11-02", "2026-11-04", building.units[0]!);
    expect(await keep(rita, building, building.units[0]!, "2026-11-03", "2026-11-05")).toBe(
      "taken",
    );
    const next = await keep(tomas, building, building.units[1]!, "2026-11-03", "2026-11-05");
    expect(await kept(next)).toBe(building.units[1]);
    // from the day the guest leaves it is hers again
    const after = await keep(rita, building, building.units[0]!, "2026-11-04", "2026-11-05");
    expect(await kept(after)).toBe(building.units[0]);
    expect(await left(building, "2026-11-02", "2026-11-05")).toEqual([2, 1, 1]);
  });

  it("are refused when every flat is sold, although the guests have no room yet", async () => {
    for (let i = 0; i < 3; i++) await stay(building, "2026-11-08", "2026-11-09", null);
    expect(await left(building, "2026-11-08", "2026-11-09")).toEqual([0]);
    expect(await keep(rita, building, building.units[0]!, "2026-11-07", "2026-11-09")).toBe(
      "taken",
    );
    expect(await left(building, "2026-11-07", "2026-11-08")).toEqual([3]);
  });

  it("are refused when the rest of the house is sold with it", async () => {
    const villa = await h.newListing();
    const floor = await h.newListing();
    await agree(rita, floor.propertyId);
    await h.run((tx) =>
      saveCombinedParts(tx, h.ORG, villa.roomTypeId, [{ partId: floor.roomTypeId, needs: 1 }]),
    );
    await stay(villa, "2026-10-20", "2026-10-22", null);
    expect(await keep(rita, floor, floor.units[0]!, "2026-10-21", "2026-10-24")).toBe("taken");
    const free = await keep(rita, floor, floor.units[0]!, "2026-10-22", "2026-10-24");
    expect(await kept(free)).toBe(floor.units[0]);
    // and nobody can book the villa over the owner's head any more
    expect(await left(villa, "2026-10-19", "2026-10-25")).toEqual([1, 0, 0, 0, 0, 1]);
  });

  it("that have gone by stay on the books when the rest is given back", async () => {
    const r = await keep(rita, building, building.units[0]!, "2026-10-02", "2026-10-05");
    const { id } = r as { id: string };
    expect(await back(rita, id, "2026-10-04")).toEqual({ from: "2026-10-04", to: "2026-10-05" });
    const own = await homes((x) => x.closures(rita, OCTOBER));
    expect(own.filter((c) => c.propertyId === building.propertyId)).toMatchObject([
      { id, from: "2026-10-02", to: "2026-10-04" },
    ]);
    expect(await left(building, "2026-10-02", "2026-10-05")).toEqual([2, 2, 3]);
    expect(await homes((x) => x.ownNights(rita, building.propertyId, 2026))).toBe(3);
    // a repair is not theirs to open
    const repair = await close(building, building.units[0]!, "2026-11-25", "2026-11-27");
    expect(await back(rita, repair)).toBeNull();
  });
});
