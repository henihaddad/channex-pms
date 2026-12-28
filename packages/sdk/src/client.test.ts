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
  });

  it("asks for smart prices, the sum behind one, and applies the nights the host picked", async () => {
    const calls: Array<{ url: string; method: string; body: unknown }> = [];
    const fake: typeof fetch = async (input, init) => {
      calls.push({
        url: input instanceof Request ? input.url : input.toString(),
        method: init?.method ?? "GET",
        body: init?.body ? JSON.parse(init.body as string) : undefined,
      });
      return new Response(JSON.stringify({ listings: [] }), { status: 200 });
    };
    const c = createClient({ baseUrl: "https://pms.example", token: "t", fetch: fake });
    await c.pricing.suggestions({ propertyId: "p", days: 30 });
    await c.pricing.explain({ propertyId: "p", night: "2026-12-31" });
    await c.pricing.history({ propertyId: "p", ratePlanId: "r", night: "2026-12-31" });
    await c.pricing.apply({ propertyId: "p", nights: ["2026-12-31"] });
    await c.pricing.set({ propertyId: "p", mode: "automatic", minMinor: 9000 });
    expect(calls).toEqual([
      {
        url: "https://pms.example/api/v1/pricing/suggestions?propertyId=p&days=30",
        method: "GET",
        body: undefined,
      },
      {
        url: "https://pms.example/api/v1/pricing/explain?propertyId=p&night=2026-12-31",
        method: "GET",
        body: undefined,
      },
      {
        url: "https://pms.example/api/v1/ari/history?propertyId=p&ratePlanId=r&night=2026-12-31",
        method: "GET",
        body: undefined,
      },
      {
        url: "https://pms.example/api/v1/pricing/suggestions/apply",
        method: "POST",
        body: { propertyId: "p", nights: ["2026-12-31"] },
      },
      {
        url: "https://pms.example/api/v1/pricing/smart",
        method: "PUT",
        body: { propertyId: "p", mode: "automatic", minMinor: 9000 },
      },
    ]);
  });

  it("reads the price on each channel and sets what is added on one", async () => {
    const calls: Array<[string, string, unknown]> = [];
    const fake: typeof fetch = async (input, init) => {
      calls.push([
        init?.method ?? "GET",
        input instanceof Request ? input.url : input.toString(),
        init?.body ? JSON.parse(init.body as string) : undefined,
      ]);
      return new Response(JSON.stringify({ channels: [], listings: [] }), { status: 200 });
    };
    const c = createClient({ baseUrl: "https://pms.example", token: "t", fetch: fake });
    await c.pricing.channels();
    await c.pricing.channels({ propertyId: "p" });
    await c.pricing.setChannelMarkup({ propertyId: "p", channel: "airbnb", markupPercent: 18.35 });
    const url = "https://pms.example/api/v1/pricing/channels";
    expect(calls).toEqual([
      ["GET", url, undefined],
      ["GET", `${url}?propertyId=p`, undefined],
      ["PUT", url, { propertyId: "p", channel: "airbnb", markupPercent: 18.35 }],
    ]);
  });

  it("links calendars, combines listings and lists who is booked twice", async () => {
    const calls: Array<[string, string, unknown]> = [];
    const fake: typeof fetch = async (input, init) => {
      calls.push([
        init?.method ?? "GET",
        input instanceof Request ? input.url : input.toString(),
        init?.body ? JSON.parse(init.body as string) : undefined,
      ]);
      return new Response(JSON.stringify({ links: [], combined: [], doubleBookings: [] }), {
        status: 200,
      });
    };
    const c = createClient({ baseUrl: "https://pms.example", token: "t", fetch: fake });
    await c.channels.calendars({ propertyId: "p" });
    await c.channels.linkCalendar({ propertyId: "p", address: "https://www.vrbo.com/a.ics" });
    await c.properties.combined();
    await c.properties.combine({
      listingId: "villa",
      parts: [{ listingId: "floor" }, { listingId: "studio", rooms: 2 }],
      previewOnly: true,
    });
    await c.reservations.doubleBookings();
    const api = "https://pms.example/api/v1";
    expect(calls).toEqual([
      ["GET", `${api}/channels/calendars?propertyId=p`, undefined],
      [
        "POST",
        `${api}/channels/calendars`,
        { propertyId: "p", address: "https://www.vrbo.com/a.ics" },
      ],
      ["GET", `${api}/properties/combined`, undefined],
      [
        "PUT",
        `${api}/properties/combined`,
        {
          listingId: "villa",
          parts: [{ listingId: "floor" }, { listingId: "studio", rooms: 2 }],
          previewOnly: true,
        },
      ],
      ["GET", `${api}/reservations/double-bookings`, undefined],
    ]);
  });

  it("reads the inbox autopilot and sets it for all listings or for one", async () => {
    const calls: Array<[string, string, unknown]> = [];
    const fake: typeof fetch = async (input, init) => {
      calls.push([
        init?.method ?? "GET",
        input instanceof Request ? input.url : input.toString(),
        init?.body ? JSON.parse(init.body as string) : undefined,
      ]);
      return new Response(JSON.stringify({ mode: "draft", listings: [] }), { status: 200 });
    };
    const c = createClient({ baseUrl: "https://pms.example", token: "t", fetch: fake });
    await c.autopilot.get({ messages: 5 });
    await c.autopilot.set({ mode: "draft" });
    await c.autopilot.set({ mode: "same", propertyId: "p" });
    const url = "https://pms.example/api/v1/autopilot";
    expect(calls).toEqual([
      ["GET", `${url}?messages=5`, undefined],
      ["PUT", url, { mode: "draft" }],
      ["PUT", url, { mode: "same", propertyId: "p" }],
    ]);
  });

  it("reads what a stay can still have, adds one thing and answers what guests asked for", async () => {
    const calls: Array<[string, string, unknown]> = [];
    const fake: typeof fetch = async (input, init) => {
      calls.push([
        init?.method ?? "GET",
        input instanceof Request ? input.url : input.toString(),
        init?.body ? JSON.parse(init.body as string) : undefined,
      ]);
      return new Response(JSON.stringify({ offers: [], requests: [] }), { status: 200 });
    };
    const c = createClient({ baseUrl: "https://pms.example", token: "t", fetch: fake });
    await c.reservations.extras("r");
    await c.reservations.addExtra("r", { propertyId: "p", kind: "late_check_out", time: "13:00" });
    await c.reservations.addExtra("r", {
      propertyId: "p",
      kind: "extra_night",
      side: "after",
      nights: 2,
      priceMinor: 0,
      tellGuest: false,
    });
    await c.extras.requests();
    await c.extras.answer("x", "p", true);
    const api = "https://pms.example/api/v1";
    expect(calls).toEqual([
      ["GET", `${api}/reservations/r/extras`, undefined],
      [
        "POST",
        `${api}/reservations/r/extras`,
        { propertyId: "p", kind: "late_check_out", time: "13:00" },
      ],
      [
        "POST",
        `${api}/reservations/r/extras`,
        {
          propertyId: "p",
          kind: "extra_night",
          side: "after",
          nights: 2,
          priceMinor: 0,
          tellGuest: false,
        },
      ],
      ["GET", `${api}/extras`, undefined],
      ["POST", `${api}/extras/x/answer`, { propertyId: "p", yes: true }],
    ]);
  });

  it("asks a guest for a payment and sees who has not paid", async () => {
    const calls: Array<[string, string, unknown]> = [];
    const fake: typeof fetch = async (input, init) => {
      calls.push([
        init?.method ?? "GET",
        input instanceof Request ? input.url : input.toString(),
        init?.body ? JSON.parse(init.body as string) : undefined,
      ]);
      return new Response(JSON.stringify({ payments: [] }), { status: 200 });
    };
    const c = createClient({ baseUrl: "https://pms.example", token: "t", fetch: fake });
    await c.payments.waiting();
    await c.reservations.payments("r");
    await c.reservations.requestPayment("r", { propertyId: "p", send: true });
    await c.reservations.requestPayment("r", {
      propertyId: "p",
      amountMinor: 4_500,
      label: "Taxi",
      addToBill: true,
    });
    const api = "https://pms.example/api/v1";
    expect(calls).toEqual([
      ["GET", `${api}/payment-requests`, undefined],
      ["GET", `${api}/payment-requests?reservationId=r`, undefined],
      ["POST", `${api}/reservations/r/payment-requests`, { propertyId: "p", send: true }],
      [
        "POST",
        `${api}/reservations/r/payment-requests`,
        { propertyId: "p", amountMinor: 4_500, label: "Taxi", addToBill: true },
      ],
    ]);
  });

  it("offers a guest a price, gives them more time and sees who has to answer", async () => {
    const calls: Array<[string, string, unknown]> = [];
    const fake: typeof fetch = async (input, init) => {
      calls.push([
        init?.method ?? "GET",
        input instanceof Request ? input.url : input.toString(),
        init?.body ? JSON.parse(init.body as string) : undefined,
      ]);
      return new Response(JSON.stringify({ quotes: [] }), { status: 200 });
    };
    const c = createClient({ baseUrl: "https://pms.example", token: "t", fetch: fake });
    const offer = {
      propertyId: "p",
      ratePlanId: "rp",
      arrivalDate: "2027-05-10",
      departureDate: "2027-05-13",
      adults: 2,
      percentOff: 10,
      extras: [{ name: "Airport transfer", free: true }],
      firstName: "Oskar",
      email: "oskar@guest.example",
      send: true,
    };
    await c.quotes.create(offer);
    await c.quotes.list();
    await c.quotes.list({ show: "all", propertyId: "p" });
    await c.quotes.update("q", "p", { action: "extend", days: 2 });
    await c.quotes.update("q", "p", { action: "withdraw" });
    const api = "https://pms.example/api/v1";
    expect(calls).toEqual([
      ["POST", `${api}/quotes`, offer],
      ["GET", `${api}/quotes`, undefined],
      ["GET", `${api}/quotes?show=all&propertyId=p`, undefined],
      ["POST", `${api}/quotes/q`, { propertyId: "p", action: "extend", days: 2 }],
      ["POST", `${api}/quotes/q`, { propertyId: "p", action: "withdraw" }],
    ]);
  });

  it("reads what has to be cleaned and gives a clean to somebody", async () => {
    const calls: Array<[string, string, unknown]> = [];
    const fake: typeof fetch = async (input, init) => {
      calls.push([
        init?.method ?? "GET",
        input instanceof Request ? input.url : input.toString(),
        init?.body ? JSON.parse(init.body as string) : undefined,
      ]);
      return new Response(JSON.stringify({ cleans: [] }), { status: 200 });
    };
    const c = createClient({ baseUrl: "https://pms.example", token: "t", fetch: fake });
    await c.cleans.list();
    await c.cleans.list({ from: "2027-01-04", show: "nobody" });
    await c.cleans.cleaners();
    await c.cleans.assign("k", "p", "dulce", "Baby cot, please");
    await c.cleans.assign("k", "p", "nobody");
    const api = "https://pms.example/api/v1";
    expect(calls).toEqual([
      ["GET", `${api}/cleans`, undefined],
      ["GET", `${api}/cleans?from=2027-01-04&show=nobody`, undefined],
      ["GET", `${api}/cleaners`, undefined],
      [
        "POST",
        `${api}/cleans/k`,
        { propertyId: "p", cleanerId: "dulce", note: "Baby cot, please" },
      ],
      ["POST", `${api}/cleans/k`, { propertyId: "p", cleanerId: "nobody" }],
    ]);
  });

  it("follows a check-in, sends its link, lets a guest in and keeps the record of a report", async () => {
    const calls: Array<[string, string, unknown]> = [];
    const fake: typeof fetch = async (input, init) => {
      calls.push([
        init?.method ?? "GET",
        input instanceof Request ? input.url : input.toString(),
        init?.body ? JSON.parse(init.body as string) : undefined,
      ]);
      return new Response(JSON.stringify({ done: false }), { status: 200 });
    };
    const c = createClient({ baseUrl: "https://pms.example", token: "t", fetch: fake });
    await c.reservations.checkIn("r");
    await c.reservations.sendCheckInLink("r", "p");
    await c.reservations.letIn("r", "p");
    await c.reservations.letIn("r", "p", false);
    await c.registrations.list();
    await c.registrations.markSent("r", { propertyId: "p", version: "v", fileNumber: 7 });
    const api = "https://pms.example/api/v1";
    expect(calls).toEqual([
      ["GET", `${api}/reservations/r/check-in`, undefined],
      ["POST", `${api}/reservations/r/check-in/link`, { propertyId: "p" }],
      ["POST", `${api}/reservations/r/check-in/let-in`, { propertyId: "p", yes: true }],
      ["POST", `${api}/reservations/r/check-in/let-in`, { propertyId: "p", yes: false }],
      ["GET", `${api}/registrations`, undefined],
      [
        "POST",
        `${api}/reservations/r/registration`,
        { propertyId: "p", version: "v", fileNumber: 7 },
      ],
    ]);
  });

  it("lists opportunities, applies the ones the host said yes to and puts one aside", async () => {
    const calls: Array<[string, string, unknown]> = [];
    const fake: typeof fetch = async (input, init) => {
      calls.push([
        init?.method ?? "GET",
        input instanceof Request ? input.url : input.toString(),
        init?.body ? JSON.parse(init.body as string) : undefined,
      ]);
      return new Response(JSON.stringify({ total: 0, opportunities: [] }), { status: 200 });
    };
    const c = createClient({ baseUrl: "https://pms.example", token: "t", fetch: fake });
    await c.opportunities.list({ kind: "blocked_nights", limit: 5 });
    await c.opportunities.apply("p", ["blocked_nights:r:1"]);
    await c.opportunities.dismiss("p", ["no_guide:p"], true);
    const base = "https://pms.example/api/v1/opportunities";
    expect(calls).toEqual([
      ["GET", `${base}?kind=blocked_nights&limit=5`, undefined],
      ["POST", `${base}/apply`, { propertyId: "p", keys: ["blocked_nights:r:1"] }],
      ["POST", `${base}/dismiss`, { propertyId: "p", keys: ["no_guide:p"], forGood: true }],
    ]);
  });
});
