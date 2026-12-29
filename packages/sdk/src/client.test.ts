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

  it("asks for what a reply needs: a time, the hour it promised, the repair it opened", async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    const fake: typeof fetch = async (input, init) => {
      calls.push({
        url: input instanceof Request ? input.url : input.toString(),
        body: JSON.parse((init?.body as string | undefined) ?? "null"),
      });
      return new Response("{}", { status: 200 });
    };
    const c = createClient({ baseUrl: "https://pms.example", fetch: fake });
    await c.conversations.send("t1", "p", "See you at noon", { sendAt: "2026-12-28T08:00:00Z" });
    await c.reservations.agreeHours("r1", "p", { checkIn: "12:00" });
    await c.conversations.reportProblem("t1", {
      propertyId: "p",
      category: "lock",
      description: "The door does not close",
    });
    await c.conversations.cancelMessage("m1", "t1", "p");
    await c.pricing.suggestions({ propertyId: "p", limit: 3 });
    await c.pricing.putBack({ propertyId: "p", changeId: "c1", night: "2026-12-30" });
    await c.moneyDue({ limit: 5 });
    await c.reservations.askToPay("r1", "p");
    expect(calls).toEqual([
      {
        url: "https://pms.example/api/v1/conversations/t1/messages",
        body: { propertyId: "p", text: "See you at noon", sendAt: "2026-12-28T08:00:00Z" },
      },
      {
        url: "https://pms.example/api/v1/reservations/r1/hours",
        body: { propertyId: "p", checkIn: "12:00" },
      },
      {
        url: "https://pms.example/api/v1/conversations/t1/problems",
        body: { propertyId: "p", category: "lock", description: "The door does not close" },
      },
      {
        url: "https://pms.example/api/v1/messages/m1/cancel",
        body: { conversationId: "t1", propertyId: "p" },
      },
      {
        url: "https://pms.example/api/v1/pricing/suggestions?propertyId=p&limit=3",
        body: null,
      },
      {
        url: "https://pms.example/api/v1/pricing/put-back",
        body: { propertyId: "p", changeId: "c1", night: "2026-12-30" },
      },
      { url: "https://pms.example/api/v1/money-due?limit=5", body: null },
      { url: "https://pms.example/api/v1/reservations/r1/ask-to-pay", body: { propertyId: "p" } },
    ]);
  });

  it("knows a guest across their stays, and takes the word of the host that one is not wanted back", async () => {
    const calls: Array<{ method: string | undefined; url: string; body: unknown }> = [];
    const fake: typeof fetch = async (input, init) => {
      calls.push({
        method: init?.method,
        url: input instanceof Request ? input.url : input.toString(),
        body: JSON.parse((init?.body as string | undefined) ?? "null"),
      });
      return new Response("{}", { status: 200 });
    };
    const c = createClient({ baseUrl: "https://pms.example", fetch: fake });
    await c.guests.find({ q: "ana silva", show: "returning" });
    await c.guests.get("g1");
    await c.guests.contact("g1");
    await c.guests.note("g1", "Allergic to feathers");
    await c.guests.doNotHostAgain("g1", "Smoked in the room");
    await c.guests.doNotHostAgain("g1", null);
    const at = "https://pms.example/api/v1/guests";
    expect(calls).toEqual([
      { method: "GET", url: `${at}?q=ana+silva&show=returning`, body: null },
      { method: "GET", url: `${at}/g1`, body: null },
      { method: "GET", url: `${at}/g1/contact`, body: null },
      { method: "POST", url: `${at}/g1/notes`, body: { text: "Allergic to feathers" } },
      {
        method: "PUT",
        url: `${at}/g1/do-not-host-again`,
        body: { doNotHostAgain: true, why: "Smoked in the room" },
      },
      { method: "PUT", url: `${at}/g1/do-not-host-again`, body: { doNotHostAgain: false } },
    ]);
  });

  it("runs the work in the places: who cleans what, and what is broken", async () => {
    const calls: Array<{ method: string | undefined; url: string; body: unknown }> = [];
    const fake: typeof fetch = async (input, init) => {
      calls.push({
        method: init?.method,
        url: input instanceof Request ? input.url : input.toString(),
        body: JSON.parse((init?.body as string | undefined) ?? "null"),
      });
      return new Response("{}", { status: 200 });
    };
    const c = createClient({ baseUrl: "https://pms.example", fetch: fake });
    await c.cleans.list({ filter: "open", firstDay: "2026-12-28" });
    await c.cleans.get("c1");
    await c.cleans.assign("c1", "p", "u1");
    await c.cleans.add({ propertyId: "p", room: "201", date: "2026-12-30", kind: "deep" });
    await c.cleans.skip("c1", "p");
    await c.cleans.setRegular("p", "u1");
    await c.repairs.list({ propertyId: "p" });
    await c.repairs.open({ propertyId: "p", description: "The lock is stiff", severity: "high" });
    await c.repairs.update("r1", "p", { fixed: true, costMinor: 4500 });
    const at = "https://pms.example/api/v1";
    expect(calls).toEqual([
      { method: "GET", url: `${at}/cleans?filter=open&firstDay=2026-12-28`, body: null },
      { method: "GET", url: `${at}/cleans/c1`, body: null },
      {
        method: "POST",
        url: `${at}/cleans/c1/assign`,
        body: { propertyId: "p", cleanerId: "u1" },
      },
      {
        method: "POST",
        url: `${at}/cleans`,
        body: { propertyId: "p", room: "201", date: "2026-12-30", kind: "deep" },
      },
      { method: "POST", url: `${at}/cleans/c1/skip`, body: { propertyId: "p", needed: false } },
      { method: "PUT", url: `${at}/properties/p/regular-cleaner`, body: { cleanerId: "u1" } },
      { method: "GET", url: `${at}/repairs?propertyId=p`, body: null },
      {
        method: "POST",
        url: `${at}/repairs`,
        body: { propertyId: "p", description: "The lock is stiff", severity: "high" },
      },
      {
        method: "POST",
        url: `${at}/repairs/r1`,
        body: { propertyId: "p", fixed: true, costMinor: 4500 },
      },
    ]);
  });

  it("moves a stay, says who sold the same rooms twice, and links listings that share them", async () => {
    const calls: Array<{ method: string | undefined; url: string; body: unknown }> = [];
    const fake: typeof fetch = async (input, init) => {
      calls.push({
        method: init?.method,
        url: input instanceof Request ? input.url : input.toString(),
        body: JSON.parse((init?.body as string | undefined) ?? "null"),
      });
      return new Response("{}", { status: 200 });
    };
    const c = createClient({ baseUrl: "https://pms.example", fetch: fake });
    await c.reservations.doubleBookings();
    await c.reservations.places("r1", { roomStayId: "s1" });
    await c.reservations.move("r1", { propertyId: "p", roomTypeId: "rt2" });
    await c.reservations.move("r1", { propertyId: "p2", back: true });
    await c.reservations.assignRoom("r1", "p", "201");
    await c.conversations.start("r1", "p");
    await c.properties.combine({ propertyId: "p", roomTypeId: "villa", madeOf: [] });
    const at = "https://pms.example/api/v1";
    expect(calls).toEqual([
      { method: "GET", url: `${at}/double-bookings`, body: null },
      { method: "GET", url: `${at}/reservations/r1/places?roomStayId=s1`, body: null },
      {
        method: "POST",
        url: `${at}/reservations/r1/move`,
        body: { propertyId: "p", roomTypeId: "rt2" },
      },
      {
        method: "POST",
        url: `${at}/reservations/r1/move`,
        body: { propertyId: "p2", back: true },
      },
      {
        method: "POST",
        url: `${at}/reservations/r1/room`,
        body: { propertyId: "p", room: "201" },
      },
      {
        method: "POST",
        url: `${at}/reservations/r1/conversation`,
        body: { propertyId: "p" },
      },
      {
        method: "POST",
        url: `${at}/combined-listings`,
        body: { propertyId: "p", roomTypeId: "villa", madeOf: [] },
      },
    ]);
  });

  it("links the calendar of a site without a connection, once it has said what that would do", async () => {
    const calls: Array<[string | undefined, string, unknown]> = [];
    const fake: typeof fetch = async (input, init) => {
      calls.push([
        init?.method,
        input instanceof Request ? input.url : input.toString(),
        JSON.parse((init?.body as string | undefined) ?? "null"),
      ]);
      return new Response(JSON.stringify({ saved: false, inShort: ["3 stays close 9 nights"] }), {
        status: 200,
      });
    };
    const c = createClient({ baseUrl: "https://pms.example", token: "t", fetch: fake });
    const calendar = { propertyId: "p", address: "https://www.vrbo.com/icalendar/a.ics" };
    await c.channels.calendars({ propertyId: "p" });
    await c.channels.calendars();
    const seen = await c.channels.linkCalendar(calendar);
    expect(seen.saved ? [] : seen.inShort).toEqual(["3 stays close 9 nights"]);
    await c.channels.linkCalendar({ ...calendar, confirm: true });
    const at = "https://pms.example/api/v1/channels/calendars";
    expect(calls).toEqual([
      ["GET", `${at}?propertyId=p`, null],
      ["GET", at, null],
      ["POST", at, calendar],
      ["POST", at, { ...calendar, confirm: true }],
    ]);
  });

  it("asks what goes out without a person, tries it first, and writes what is missing", async () => {
    const calls: Array<[string | undefined, string, unknown]> = [];
    const fake: typeof fetch = async (input, init) => {
      calls.push([
        init?.method,
        input instanceof Request ? input.url : input.toString(),
        JSON.parse((init?.body as string | undefined) ?? "null"),
      ]);
      return new Response("{}", { status: 200 });
    };
    const c = createClient({ baseUrl: "https://pms.example", token: "t", fetch: fake });
    const rules = { propertyId: "p", on: true, onlyBetween: { from: "22:00", to: "08:00" } };
    await c.answers.get({ questions: 5 });
    await c.answers.try("p", "Is there an iron?");
    await c.answers.try("p", "Is there an iron?", "coming");
    await c.answers.set(rules);
    await c.answers.set({ ...rules, confirm: true });
    await c.conversations.automaticAnswer("t1", "p", "stop");
    await c.properties.writeInGuide("p", { section: "amenities", text: "The iron is there." });
    const at = "https://pms.example/api/v1";
    expect(calls).toEqual([
      ["GET", `${at}/answers?questions=5`, null],
      ["GET", `${at}/answers/try?propertyId=p&text=Is+there+an+iron%3F`, null],
      ["GET", `${at}/answers/try?propertyId=p&text=Is+there+an+iron%3F&asker=coming`, null],
      ["PUT", `${at}/answers`, rules],
      ["PUT", `${at}/answers`, { ...rules, confirm: true }],
      ["POST", `${at}/conversations/t1/automatic-answer`, { propertyId: "p", what: "stop" }],
      ["PUT", `${at}/properties/p/guide`, { section: "amenities", text: "The iron is there." }],
    ]);
  });

  it("reads the reports there are, and one of them", async () => {
    const urls: string[] = [];
    const c = createClient({
      baseUrl: "https://pms.example",
      fetch: async (input) => {
        urls.push(input instanceof Request ? input.url : input.toString());
        return new Response("{}", { status: 200 });
      },
    });
    await c.reports.list();
    await c.reports.run("city_tax", { period: "last_month", sort: "city_tax_here.desc", limit: 5 });
    expect(urls).toEqual([
      "https://pms.example/api/v1/reports",
      "https://pms.example/api/v1/reports/city_tax/rows?period=last_month&sort=city_tax_here.desc&limit=5",
    ]);
  });

  it("a 409 that reports moved cells is an answer, a 409 that refuses is an error", async () => {
    const answer = (body: unknown) =>
      createClient({
        baseUrl: "https://pms.example",
        fetch: async () => new Response(JSON.stringify(body), { status: 409 }),
      });
    const edit = { undoId: null, outcomes: [] };
    await expect(answer(edit).ari.editRates({ propertyId: "p", edits: [] })).resolves.toEqual(edit);
    const refusal = { title: "The guest cannot move there", status: 409, detail: "Taken" };
    await expect(answer(refusal).reservations.assignRoom("r1", "p", "201")).rejects.toMatchObject({
      status: 409,
      message: "Taken",
    });
    await expect(
      answer(refusal).reservations.move("r1", { propertyId: "p", roomTypeId: "rt2" }),
    ).rejects.toBeInstanceOf(ApiError);
  });
});
