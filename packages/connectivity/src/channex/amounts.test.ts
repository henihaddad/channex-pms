import { describe, expect, it } from "vitest";
import { resolve } from "node:path";
import { ChannexProvider, parseRevision } from "./provider.js";
import { loadFixtures, ReplayTransport } from "../transport/fixtures.js";

const CHANNEL = "3d5a8f2e-1c4b-4a0e-9f7d-2b6c8e1a5d90";
const fixtures = loadFixtures(resolve(import.meta.dirname, "../../fixtures/channex"));

/** The recorded calendar of a listing, priced in another currency. */
async function calendarIn(currency: string | null, prices: number[]) {
  const [key, recorded] = [...fixtures].find(([k]) => k.includes("get_listing_calendar"))!;
  const changed = structuredClone(recorded);
  const { calendar } = (changed.response.body as { data: { calendar: Record<string, unknown> } })
    .data;
  if (currency === null) delete calendar.listing_currency;
  else calendar.listing_currency = currency;
  (calendar.days as Array<Record<string, unknown>>).forEach((d, i) => {
    d.daily_price = prices[i];
  });
  const provider = new ChannexProvider(new ReplayTransport(new Map([[key, changed]])));
  const read = await provider.getChannelListingCalendar(
    { id: CHANNEL },
    "12345678",
    { from: "2026-10-01", to: "2026-10-03" },
    { dedupeKey: "t", requestId: "r" },
  );
  return [read.currency, ...read.days.map((d) => d.priceMinor)];
}

const revision = (attributes: Record<string, unknown>) =>
  parseRevision({
    id: "rev",
    attributes: {
      id: "rev",
      booking_id: "b",
      property_id: "p",
      status: "new",
      arrival_date: "2026-10-01",
      departure_date: "2026-10-02",
      ...attributes,
    },
  });

describe("amounts in currencies without cents, or with three places", () => {
  it("reads a listing's prices in its own currency", async () => {
    expect(await calendarIn("EUR", [140, 140.5, 0])).toEqual(["EUR", 14000, 14050, 0]);
    expect(await calendarIn("JPY", [14000, 9800, 12000])).toEqual(["JPY", 14000, 9800, 12000]);
    expect(await calendarIn("TND", [250, 250.5, 99.9])).toEqual(["TND", 250000, 250500, 99900]);
    expect(await calendarIn(null, [140, 140, 160])).toEqual(["EUR", 14000, 14000, 16000]);
  });

  it("takes in a booking whose amounts carry more places than its currency has", () => {
    const stay = (currency: string, amount: string, day: string) => {
      const r = revision({
        currency,
        amount,
        rooms: [
          {
            checkin_date: "2026-10-01",
            checkout_date: "2026-10-02",
            days: { "2026-10-01": day },
            occupancy: { adults: 2 },
          },
        ],
      });
      return [r.amount, r.rooms[0]?.days["2026-10-01"]];
    };
    expect(stay("JPY", "12000.00", "12000.00")).toEqual([12000, 12000]);
    expect(stay("EUR", "100.00", "33.3333")).toEqual([10000, 3333]);
    expect(stay("TND", "250.00", "250.500")).toEqual([250000, 250500]);
  });

  it("tells a tax inside the price from one that never was in it", () => {
    const taxes = (ota_name: string, room: Record<string, unknown>) =>
      revision({
        currency: "EUR",
        amount: "200.00",
        ota_name,
        rooms: [
          {
            checkin_date: "2026-10-01",
            checkout_date: "2026-10-02",
            days: { "2026-10-01": "200.00" },
            occupancy: { adults: 2 },
            ...room,
          },
        ],
      }).taxes?.map((t) => [t.name, t.amount, t.isInclusive, t.withheldByOta ?? false]);
    const line = (name: string, total_price: string, more: Record<string, unknown>) => ({
      name,
      total_price,
      type: "tax",
      ...more,
    });
    expect(
      taxes("Booking.com", {
        taxes: [line("VAT", "18.00", { is_inclusive: true })],
        collected_taxes: [line("City tax", "4.00", { is_inclusive: false, is_withheld: true })],
      }),
    ).toEqual([
      ["VAT", 1800, true, false],
      ["City tax", 400, false, true],
    ]);
    // Airbnb pays out what is left after it: nobody may take it off a second time
    expect(
      taxes("Airbnb", {
        taxes: [line("Withholding", "9.00", { is_inclusive: true, is_withheld: true })],
      }),
    ).toEqual([["Withholding", 900, false, true]]);
  });

  it("reads a virtual card's balance by the places Channex names", () => {
    const balance = (currency: string, value: string, places?: string) =>
      revision({
        currency,
        amount: "1",
        guarantee: {
          is_virtual: true,
          meta: {
            virtual_card_currency_code: currency,
            virtual_card_current_balance: value,
            ...(places === undefined ? {} : { virtual_card_decimal_places: places }),
          },
        },
      }).guarantee?.virtualCard?.balanceMinor;
    expect(balance("EUR", "6755", "2")).toBe(6755);
    expect(balance("EUR", "5", "2")).toBe(5);
    expect(balance("EUR", "67.55", "2")).toBe(6755);
    expect(balance("JPY", "675500", "2")).toBe(6755);
    expect(balance("JPY", "6755", "0")).toBe(6755);
    expect(balance("TND", "6755", "2")).toBe(67550);
    expect(balance("EUR", "6755")).toBe(6755);
    expect(balance("EUR", "unknown", "2")).toBe(0);
  });
});
