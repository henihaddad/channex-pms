import { describe, expect, it } from "vitest";
import { parseRevision } from "./provider.js";

describe("the balance of a virtual card", () => {
  const balance = (currency: string, value: unknown, places?: unknown) =>
    parseRevision({
      id: "rev",
      attributes: {
        id: "rev",
        booking_id: "b",
        property_id: "p",
        status: "new",
        arrival_date: "2026-10-01",
        departure_date: "2026-10-02",
        currency: "EUR",
        amount: "1",
        guarantee: {
          is_virtual: true,
          meta: {
            virtual_card_currency_code: currency,
            virtual_card_current_balance: value,
            ...(places === undefined ? {} : { virtual_card_decimal_places: places }),
          },
        },
      },
    }).guarantee?.virtualCard;

  it("has as many places as the channel names, whatever its currency has", () => {
    expect(balance("EUR", "6755", "2")).toEqual({ currency: "EUR", balanceMinor: 6755 });
    expect(balance("EUR", "5", "2")?.balanceMinor).toBe(5);
    expect(balance("GBP", 10000, 2)?.balanceMinor).toBe(10000);
    expect(balance("JPY", "675500", "2")?.balanceMinor).toBe(6755);
    expect(balance("JPY", "6755", "0")?.balanceMinor).toBe(6755);
    expect(balance("TND", "6755", "2")?.balanceMinor).toBe(67550);
  });

  it("is in the currency's own places where none are named, or a figure with a point", () => {
    expect(balance("EUR", "6755")?.balanceMinor).toBe(6755);
    expect(balance("TND", "6755")?.balanceMinor).toBe(6755);
    expect(balance("EUR", "67.55", "2")?.balanceMinor).toBe(6755);
    expect(balance("JPY", "6755.00")?.balanceMinor).toBe(6755);
  });

  it("never keeps a booking out, whatever stands there", () => {
    expect(balance("EUR", "unknown", "2")?.balanceMinor).toBe(0);
    expect(balance("", "6755", "2")).toEqual({ currency: "EUR", balanceMinor: 6755 });
  });
});
