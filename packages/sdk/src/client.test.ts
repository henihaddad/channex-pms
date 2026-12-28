import { describe, expect, it } from "vitest";
import { ApiError, createClient } from "./index.js";

describe("sdk client", () => {
  it("sends bearer, org header and JSON, and maps problems to ApiError", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fake: typeof fetch = async (input, init) => {
      const url = input instanceof Request ? input.url : input.toString();
      calls.push({ url, init: init ?? {} });
      if (url.includes("/properties"))
        return new Response(JSON.stringify([{ id: "p1" }]), { status: 200 });
      return new Response(JSON.stringify({ status: 403, detail: "no", missing: "ari:read" }), {
        status: 403,
      });
    };
    const c = createClient({ baseUrl: "https://pms.example", token: "t", orgId: "o", fetch: fake });
    expect(await c.properties.list()).toEqual([{ id: "p1" }]);
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe("Bearer t");
    expect((calls[0]!.init.headers as Record<string, string>)["x-pms-org"]).toBe("o");
    await expect(
      c.ari.grid({ from: "2026-10-01", to: "2026-10-02", propertyIds: ["a", "b"] }),
    ).rejects.toBeInstanceOf(ApiError);
    expect(calls[1]!.url).toContain("propertyId=a&propertyId=b");
  });

  it("speaks the day-to-day operations with an API key, which carries its own organization", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fake: typeof fetch = async (input, init) => {
      calls.push({
        url: input instanceof Request ? input.url : input.toString(),
        init: init ?? {},
      });
      return new Response(JSON.stringify({ applied: true }), { status: 200 });
    };
    const key = `otab_${"a".repeat(40)}`;
    const c = createClient({ baseUrl: "https://pms.example", token: key, orgId: "o", fetch: fake });
    await c.ari.setPrices({
      propertyId: "p",
      firstNight: "2026-12-01",
      lastNight: "2026-12-03",
      priceMinor: 12000,
    });
    await c.conversations.list({ filter: "needs_reply", limit: 5 });
    await c.conversations.send("t1", "p", "Hello");
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers.authorization).toBe(`Bearer ${key}`);
    expect(headers["x-pms-org"]).toBeUndefined();
    expect(calls[0]!.init.method).toBe("PUT");
    expect(calls[0]!.url).toBe("https://pms.example/api/v1/ari/prices");
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({
      propertyId: "p",
      firstNight: "2026-12-01",
      lastNight: "2026-12-03",
      priceMinor: 12000,
    });
    expect(calls[1]!.url).toBe(
      "https://pms.example/api/v1/conversations?filter=needs_reply&limit=5",
    );
    expect(calls[2]!.url).toBe("https://pms.example/api/v1/conversations/t1/messages");
    expect(JSON.parse(calls[2]!.init.body as string)).toEqual({ propertyId: "p", text: "Hello" });

    calls.length = 0;
    await c.guests.find({ q: "ana silva", show: "returning" });
    await c.guests.doNotHostAgain("g1", "Smoked in the room");
    await c.guests.doNotHostAgain("g1", null);
    expect(calls.map((x) => [x.init.method, x.url.replace("https://pms.example", "")])).toEqual([
      ["GET", "/api/v1/guests?q=ana+silva&show=returning"],
      ["PUT", "/api/v1/guests/g1/do-not-host-again"],
      ["PUT", "/api/v1/guests/g1/do-not-host-again"],
    ]);
    expect(calls.slice(1).map((x) => JSON.parse(x.init.body as string) as unknown)).toEqual([
      { doNotHostAgain: true, why: "Smoked in the room" },
      { doNotHostAgain: false },
    ]);
    await c.opportunities.list({ kind: "gap", limit: 3 });
    expect(calls[3]!.url).toBe("https://pms.example/api/v1/opportunities?kind=gap&limit=3");
    await c.opportunities.take("p", "gap:rt:2027-01-01@2.20000.2.0.4");
    expect(JSON.parse(calls[4]!.init.body as string)).toEqual({
      propertyId: "p",
      opportunityId: "gap:rt:2027-01-01@2.20000.2.0.4",
    });
    await c.reservations.places("b1", { roomStayId: "r1" });
    expect(calls[5]!.url).toBe("https://pms.example/api/v1/reservations/b1/places?roomStayId=r1");
    await c.reservations.move("b1", { propertyId: "p", roomTypeId: "rt2" });
    expect(calls[6]!.url).toBe("https://pms.example/api/v1/reservations/b1/move");
    expect(JSON.parse(calls[6]!.init.body as string)).toEqual({
      propertyId: "p",
      roomTypeId: "rt2",
    });
    await c.properties.combine({ propertyId: "p", roomTypeId: "villa", madeOf: [] });
    expect(calls[7]!.url).toBe("https://pms.example/api/v1/combined-listings");
    await c.conversations.start("b1", "p");
    expect(calls[8]!.url).toBe("https://pms.example/api/v1/reservations/b1/conversation");
    calls.length = 0;
    await c.moneyDue({ limit: 5 });
    await c.reservations.askToPay("r1", "p");
    await c.reservations.cancel("r1", "p", { feeMinor: 0 });
    expect(calls.map((x) => x.url)).toEqual([
      "https://pms.example/api/v1/money-due?limit=5",
      "https://pms.example/api/v1/reservations/r1/ask-to-pay",
      "https://pms.example/api/v1/reservations/r1/cancel",
    ]);
    expect(JSON.parse(calls[1]!.init.body as string)).toEqual({ propertyId: "p" });
    expect(JSON.parse(calls[2]!.init.body as string)).toEqual({ propertyId: "p", feeMinor: 0 });
    calls.length = 0;
    await c.reports.list();
    await c.reports.run("city_tax", { period: "last_month", sort: "city_tax_here.desc" });
    expect(calls.map((x) => x.url)).toEqual([
      "https://pms.example/api/v1/reports",
      "https://pms.example/api/v1/reports/city_tax/rows?period=last_month&sort=city_tax_here.desc",
    ]);
  });
});
