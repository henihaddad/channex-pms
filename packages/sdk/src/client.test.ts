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
    await expect(answer(refusal).reservations.move("r1", "p", "201")).rejects.toMatchObject({
      status: 409,
      message: "Taken",
    });
  });
});
