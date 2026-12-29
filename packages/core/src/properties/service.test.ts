import { describe, expect, it } from "vitest";
import { FakeClock } from "../shared/clock.js";
import { Id } from "../shared/id.js";
import type { PropertyRepository } from "./ports.js";
import { createProperty, fromCsvRow, fromTemplate } from "./service.js";

function memoryRepo() {
  const calls: Record<string, unknown[]> = {
    property: [],
    groups: [],
    roomTypes: [],
    units: [],
    ratePlans: [],
    cells: [],
    availability: [],
    webhook: [],
  };
  const repo: PropertyRepository = {
    insertProperty: async (p) => {
      calls.property!.push(p);
    },
    addToGroups: async (id, g) => {
      calls.groups!.push([id, g]);
    },
    insertRoomType: async (rt) => {
      calls.roomTypes!.push(rt);
    },
    insertUnit: async (u) => {
      calls.units!.push(u);
    },
    insertRatePlan: async (rp) => {
      calls.ratePlans!.push(rp);
    },
    seedRateCells: async (_p, cells) => {
      calls.cells!.push(...cells);
    },
    seedAvailability: async (_p, rt, from, days, available) => {
      calls.availability!.push({ rt, from, days, available });
    },
    setWebhookCredentials: async (id, token, secret) => {
      calls.webhook!.push({ id, token, secret });
    },
  };
  return { repo, calls };
}

const deps = (repo: PropertyRepository) => ({
  repo,
  clock: new FakeClock("2026-09-02T12:00:00Z"),
  orgId: Id.next(),
  horizonDays: 30,
  webhookCredentials: async () => ({ token: "t", secretSealed: "s" }),
});

describe("createProperty", () => {
  it("refuses two rooms or two rates of a room by one name: nothing could tell them apart", async () => {
    const make = async (rooms: string[], rates: Array<[room: string, title: string]>) => {
      const { repo, calls } = memoryRepo();
      const r = await createProperty(deps(repo), {
        title: "Guesthouse",
        kind: "multi_unit",
        currency: "EUR",
        timezone: "UTC",
        roomTypes: rooms.map((title) => ({ title, countOfRooms: 1, occAdults: 2, occChildren: 0 })),
        ratePlans: rates.map(([roomTypeTitle, title]) => ({
          roomTypeTitle,
          title,
          baseRateMinor: 10_000,
        })),
      });
      return r.ok ? "created" : `${r.error.code}, ${String(calls.property!.length)} written`;
    };
    expect(await make(["Double", "double  "], [])).toBe("property.same_room, 0 written");
    expect(
      await make(
        ["Double"],
        [
          ["Double", "Standard"],
          ["Double", "standard"],
        ],
      ),
    ).toBe("property.same_rate, 0 written");
    // the same rate name in two rooms is the usual case, and words do not run into each other
    expect(
      await make(
        ["Double", "Double room"],
        [
          ["Double", "Standard"],
          ["Double room", "Standard"],
          ["Double", "Room standard"],
        ],
      ),
    ).toBe("created");
  });

  it("single_unit: the listing sleeps what the manager said, two when unsaid or out of range", async () => {
    const make = async (sleeps?: number) => {
      const { repo } = memoryRepo();
      const r = await createProperty(deps(repo), {
        title: "Loft",
        kind: "single_unit",
        currency: "EUR",
        timezone: "Europe/Lisbon",
        ...(sleeps === undefined ? {} : { sleeps }),
      });
      if (!r.ok) throw r.error;
      return r.value.roomTypes[0]!;
    };
    expect(await make(4)).toMatchObject({ occAdults: 4, maxOccupancy: 4, defaultOccupancy: 4 });
    expect((await make()).occAdults).toBe(2);
    expect((await make(0)).occAdults).toBe(2);
    expect((await make(2.5)).occAdults).toBe(2);
  });
  it("single_unit: exactly one system-managed room type and unit, seeded horizon (MODEL-1, INV-11)", async () => {
    const { repo, calls } = memoryRepo();
    const r = await createProperty(deps(repo), {
      title: "Alfama 2B",
      kind: "single_unit",
      currency: "EUR",
      timezone: "Europe/Lisbon",
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.roomTypes).toHaveLength(1);
    expect(r.value.roomTypes[0]).toMatchObject({
      countOfRooms: 1,
      isSystemManaged: true,
      title: "Alfama 2B",
    });
    expect(r.value.units).toHaveLength(1);
    expect(r.value.ratePlans).toHaveLength(1);
    expect(r.value.seededCells).toBe(30);
    expect(calls.cells![0]).toMatchObject({
      date: "2026-09-02",
      values: { rate: 10000, minStay: 1 },
    });
    expect(calls.availability![0]).toMatchObject({ days: 30, available: 1 });
    expect(calls.webhook).toHaveLength(1);
  });

  it("hotel: room types with numbered units and named rate plans per room type", async () => {
    const { repo } = memoryRepo();
    const r = await createProperty(deps(repo), {
      title: "Hotel",
      kind: "hotel",
      currency: "EUR",
      timezone: "Europe/Lisbon",
      roomTypes: [
        { title: "Double", countOfRooms: 3, occAdults: 2, occChildren: 1 },
        { title: "Suite", countOfRooms: 1, occAdults: 3, occChildren: 1, unitNames: ["Penthouse"] },
      ],
      ratePlans: [
        { title: "BAR", roomTypeTitle: "Double", baseRateMinor: 12000 },
        { title: "BAR", roomTypeTitle: "Suite", baseRateMinor: 30000 },
      ],
    });
    if (!r.ok) throw new Error(r.error.message);
    expect(r.value.units.map((u) => u.name)).toEqual([
      "Double 1",
      "Double 2",
      "Double 3",
      "Penthouse",
    ]);
    expect(r.value.ratePlans.map((p) => p.roomTypeId)).toEqual([
      r.value.roomTypes[0]!.id,
      r.value.roomTypes[1]!.id,
    ]);
    expect(r.value.roomTypes.every((rt) => !rt.isSystemManaged)).toBe(true);
  });

  it("rejects a multi_unit without room types and bad currency", async () => {
    const { repo } = memoryRepo();
    expect(
      (
        await createProperty(deps(repo), {
          title: "x",
          kind: "multi_unit",
          currency: "EUR",
          timezone: "UTC",
        })
      ).ok,
    ).toBe(false);
    expect(
      (
        await createProperty(deps(repo), {
          title: "x",
          kind: "single_unit",
          currency: "euro",
          timezone: "UTC",
        })
      ).ok,
    ).toBe(false);
  });

  it("templates and CSV rows produce inputs", () => {
    const t = {
      id: Id.next(),
      name: "City flat",
      payload: {
        kind: "single_unit" as const,
        currency: "EUR",
        timezone: "Europe/Lisbon",
        ratePlans: [{ title: "Standard", baseRateMinor: 9000 }],
      },
    };
    expect(fromTemplate(t, { title: "Chiado Loft" })).toMatchObject({
      title: "Chiado Loft",
      kind: "single_unit",
      currency: "EUR",
    });
    const row = fromCsvRow(
      { title: "Lagos Villa", kind: "single_unit", base_rate: "150.50", city: "Lagos" },
      { currency: "EUR", timezone: "Europe/Lisbon" },
    );
    expect(row.ok && row.value.ratePlans?.[0]?.baseRateMinor).toBe(15050);
    expect(fromCsvRow({ title: "" }, { currency: "EUR", timezone: "UTC" }).ok).toBe(false);
  });

  it("reads a row's price in the row's own currency, and says when it can't be one", () => {
    const row = (more: Record<string, string>) =>
      fromCsvRow({ title: "Dar Sidi", ...more }, { currency: "EUR", timezone: "Africa/Tunis" });
    const price = (base_rate: string, currency: string) => {
      const r = row({ base_rate, currency });
      return r.ok ? r.value.ratePlans?.[0]?.baseRateMinor : r.error.code;
    };
    expect(price("180,500", "tnd")).toBe(180_500);
    expect(price("18000", "JPY")).toBe(18_000);
    // nothing filled in: a price to begin with, a hundred of most currencies
    expect(price("", "TND")).toBe(100_000);
    expect(price("", "JPY")).toBe(10_000);
    expect(price("cheap", "EUR")).toBe("import.base_rate");
  });

  it("takes what a row leaves empty from the template: its kind, its rooms and each room's rate", () => {
    const template = {
      kind: "hotel" as const,
      currency: "TND",
      timezone: "Africa/Tunis",
      roomTypes: [
        { title: "Double", countOfRooms: 4, occAdults: 2, occChildren: 1 },
        { title: "Suite", countOfRooms: 1, occAdults: 4, occChildren: 0 },
      ],
      ratePlans: [
        { title: "Standard", roomTypeTitle: "Double", baseRateMinor: 180_500, minStay: 2 },
        { title: "Standard", roomTypeTitle: "Suite", baseRateMinor: 420_000 },
      ],
    };
    const row = (more: Record<string, string>) => {
      const r = fromCsvRow(
        { title: "Dar Sidi", ...more },
        { currency: "EUR", timezone: "Europe/Lisbon", template },
      );
      if (!r.ok) return r.error.code;
      const { kind, currency, timezone, roomTypes = [], ratePlans = [] } = r.value;
      return {
        is: [kind, currency, timezone],
        rooms: roomTypes.map((x) => x.title),
        rates: ratePlans.map((x) => [x.roomTypeTitle, x.baseRateMinor, x.minStay]),
      };
    };
    expect(row({})).toEqual({
      is: ["hotel", "TND", "Europe/Lisbon"],
      rooms: ["Double", "Suite"],
      rates: [
        ["Double", 180_500, 2],
        ["Suite", 420_000, 1],
      ],
    });
    // what the file says counts for every room; a price of the template is none in another currency
    expect(row({ base_rate: "95", min_stay: "3", timezone: "Africa/Tunis" })).toMatchObject({
      is: ["hotel", "TND", "Africa/Tunis"],
      rates: [
        ["Double", 95_000, 3],
        ["Suite", 95_000, 3],
      ],
    });
    expect(row({ currency: "eur" })).toMatchObject({
      rates: [
        ["Double", 10_000, 2],
        ["Suite", 10_000, 1],
      ],
    });
    // an apartment has neither
    expect(row({ kind: "single_unit" })).toMatchObject({
      is: ["single_unit", "TND", "Europe/Lisbon"],
      rooms: [],
      rates: [[undefined, 100_000, 1]],
    });
  });

  it("names the column of a row that can't be read, and what stands there", () => {
    const no = (more: Record<string, string>) => {
      const r = fromCsvRow(
        { title: "Dar Sidi", ...more },
        { currency: "EUR", timezone: "Africa/Tunis" },
      );
      return r.ok ? "read" : [r.error.code, r.error.details?.text];
    };
    expect(no({ title: " " })).toEqual(["import.title", ""]);
    expect(no({ kind: "castle" })).toEqual(["import.kind", "castle"]);
    expect(no({ kind: "hotel" })).toEqual(["import.rooms", "hotel"]);
    expect(no({ currency: "euros" })).toEqual(["import.currency", "EUROS"]);
    expect(no({ timezone: "Lisbon" })).toEqual(["import.timezone", "Lisbon"]);
    expect(no({ base_rate: "cheap" })).toEqual(["import.base_rate", "cheap"]);
    expect(no({ min_stay: "a week" })).toEqual(["import.min_stay", "a week"]);
  });

  it("takes whole nights for a minimum stay, a year of them at most", () => {
    const nights = (min_stay: string) => {
      const r = fromCsvRow(
        { title: "Dar Sidi", min_stay },
        { currency: "EUR", timezone: "Africa/Tunis" },
      );
      return r.ok ? r.value.ratePlans?.[0]?.minStay : r.error.code;
    };
    expect([nights(""), nights("3")]).toEqual([1, 3]);
    for (const typed of ["-2", "0", "2.5", "a week", "9999"])
      expect(nights(typed), typed).toBe("import.min_stay");
  });
});
