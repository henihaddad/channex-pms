import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { isPermission } from "@pms/authz";
import { apiKeyPermissions, API_KEY_ACCESS_LEVELS } from "@pms/core";
import { PERMISSIONS } from "@pms/authz";
import { NextRequest } from "next/server";
import { z } from "zod";
import { restOptions } from "./op";
import { cancelReservation, createReservation, OPS, setPrices, undoChange } from "./ops";
import { opPaths } from "../../api/openapi";
import { propertyInputSchema } from "../../api/schemas";
import { POST as bulk } from "../../app/api/v1/ari/bulk/route";
import { HttpProblem } from "../errors";
import { toolError } from "./mcp";

const web = resolve(import.meta.dirname, "../../..");
const manifest = JSON.parse(readFileSync(resolve(web, "handlers.manifest.json"), "utf8")) as Array<{
  file: string;
  export: string;
  permission?: string;
}>;
const routeFile = (path: string) => `src/app${path.replace(/\{id\}/g, "[id]")}/route.ts`;

/**
 * The op table is the contract behind both doors (spec 04 §4.7a): every MCP tool has a REST
 * route with the same permission, and the OpenAPI document lists it.
 */
describe("the input of a REST door (spec 04 §4.7a)", () => {
  const read = (path: string, init?: RequestInit) => {
    const { input } = restOptions(undoChange);
    return input(new NextRequest(`https://pms.example${path}`, init as never), { id: "op1" });
  };
  it("comes from the query when a write has no body, and from the body when it has one", async () => {
    const want = { undoId: "op1", propertyId: "p1" };
    expect(await read("/x?propertyId=p1", { method: "POST" })).toEqual(want);
    const body = JSON.stringify({ propertyId: "p1" });
    expect(await read("/x", { method: "POST", body })).toEqual(want);
    // the body wins: one request never mixes two sources
    expect(await read("/x?propertyId=other", { method: "POST", body })).toEqual(want);
  });
  it("refuses a body that is not a JSON object, and a missing property", async () => {
    for (const body of ["not json", "[1]", '"text"', "null"])
      await expect(read("/x?propertyId=p1", { method: "POST", body })).rejects.toMatchObject({
        status: 400,
      });
    await expect(read("/x", { method: "POST" })).rejects.toMatchObject({ status: 400 });
  });
});

describe("an amount nobody gave (spec 14 §14.8)", () => {
  const nights = { propertyId: "p1", firstNight: "2027-01-01", lastNight: "2027-01-02" };
  const price = (priceMinor: unknown) => setPrices.schema.safeParse({ ...nights, priceMinor });
  it("is refused, never read as nothing", () => {
    for (const nobody of [null, "", "  ", false, [], undefined, "a lot"])
      expect(price(nobody).success, JSON.stringify(nobody)).toBe(false);
    expect(price(12_000).data?.priceMinor).toBe(12_000);
    expect(price("12000").data?.priceMinor).toBe(12_000);
    expect(price(0).data?.priceMinor).toBe(0);

    const stay = { reservationId: "b1", propertyId: "p1" };
    expect(cancelReservation.schema.safeParse(stay).data).toEqual(stay);
    expect(cancelReservation.schema.safeParse({ ...stay, feeMinor: null }).success).toBe(false);
    expect(
      createReservation.schema.safeParse({ totalMinor: null }).error?.issues.map((i) => i.path[0]),
    ).toContain("totalMinor");

    const property = (baseRateMinor: unknown) =>
      propertyInputSchema.safeParse({
        title: "Dar Zarrouk",
        kind: "single_unit",
        currency: "tnd",
        timezone: "Africa/Tunis",
        ratePlans: [{ title: "Standard", baseRateMinor }],
      });
    expect(property(null).success).toBe(false);
    expect(property(180_500).data?.ratePlans?.[0]).toMatchObject({
      baseRateMinor: 180_500,
      minStay: 1,
    });
  });
  it("is still described to an assistant as a whole number", () => {
    const { properties, required } = z.toJSONSchema(setPrices.schema, { io: "input" });
    expect(properties?.priceMinor).toMatchObject({ type: "integer", minimum: 0 });
    expect((properties?.priceMinor as { description: string }).description).toContain(
      "minor units",
    );
    expect(required).toContain("priceMinor");
    const cancel = z.toJSONSchema(cancelReservation.schema, { io: "input" });
    expect(cancel.properties?.feeMinor).toMatchObject({ type: "integer" });
    expect(cancel.required).not.toContain("feeMinor");
  });
});

describe("a request a route cannot read", () => {
  const ask = async (body: string) => {
    const res = await bulk(
      new NextRequest("https://pms.example/api/v1/ari/bulk", { method: "POST", body }),
      { params: Promise.resolve({}) },
    );
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  it("is the caller's mistake, with what is wrong in it, and never an internal error", async () => {
    const missing = await ask(JSON.stringify({ propertyId: "p1" }));
    expect(missing.status).toBe(400);
    expect(missing.body).toMatchObject({ code: "bad_request", detail: "Validation failed" });
    expect((missing.body.issues as Array<{ path: string[] }>).map((i) => i.path[0])).toContain(
      "ratePlanIds",
    );
    expect(await ask("not json")).toMatchObject({
      status: 400,
      body: { detail: "Body must be JSON" },
    });
  });
});

describe("agent operations", () => {
  it("has the tools the host's assistant needs, uniquely named", () => {
    const names = OPS.map((o) => o.name);
    expect(new Set(names).size).toBe(names.length);
    for (const n of names) expect(n).toMatch(/^[a-z]+(_[a-z]+)*$/);
    expect(names).toEqual(
      expect.arrayContaining([
        "list_properties",
        "get_calendar",
        "set_prices",
        "set_availability",
        "set_min_stay",
        "list_reservations",
        "get_reservation",
        "create_reservation",
        "set_arrival_time",
        "tell_cleaners",
        "cancel_reservation",
        "find_guests",
        "get_guest",
        "get_guest_contact",
        "add_guest_note",
        "set_do_not_host_again",
        "list_conversations",
        "read_conversation",
        "start_conversation",
        "send_message",
        "add_note",
        "list_reviews",
        "reply_to_review",
        "list_channels",
        "get_sync_health",
        "get_today",
        "list_opportunities",
        "take_opportunity",
        "undo_change",
        "list_double_bookings",
        "find_other_places",
        "move_reservation",
        "list_money_due",
        "ask_guest_to_pay",
        "list_reports",
        "run_report",
        "combine_listings",
        "connect_airbnb",
        "list_airbnb_listings",
        "import_airbnb_listing",
        "activate_channel",
        "pause_channel",
        "resume_channel",
      ]),
    );
  });

  it("each REST door is a wrapped route with the op's own permission", () => {
    for (const o of OPS) {
      expect(isPermission(o.permission)).toBe(true);
      const file = routeFile(o.rest.path);
      expect(existsSync(resolve(web, file)), file).toBe(true);
      const entry = manifest.find((m) => m.file === file && m.export === o.rest.method);
      expect(entry?.permission, `${o.rest.method} ${file}`).toBe(o.permission);
    }
  });

  it("every write lands on a property scope and reads never claim to write", () => {
    for (const o of OPS) {
      if (o.write && o.orgWide) {
        expect(o.scope, o.name).toBe("organization");
        expect(o.rest.method).not.toBe("GET");
      } else if (o.write) {
        expect(o.scope, o.name).toBe("property");
        expect(o.resolveScope, o.name).toBeDefined();
        expect(o.rest.method).not.toBe("GET");
      } else expect(o.rest.method, o.name).toBe("GET");
    }
  });

  it("a read-only key holds no permission a write op needs", () => {
    const ro = new Set(apiKeyPermissions("read_only", PERMISSIONS));
    for (const o of OPS.filter((x) => x.write)) expect(ro.has(o.permission), o.name).toBe(false);
    // and every level can at least read something an op serves
    for (const level of API_KEY_ACCESS_LEVELS) {
      const ps = new Set(apiKeyPermissions(level, PERMISSIONS));
      expect(
        OPS.some((o) => ps.has(o.permission)),
        level,
      ).toBe(true);
    }
  });

  it("the OpenAPI document lists every operation", () => {
    const paths = opPaths();
    for (const o of OPS) expect(paths[o.rest.path]?.[o.rest.method.toLowerCase()]).toBeDefined();
  });

  it("a refusal reads as a tool error naming what the key lacks", () => {
    const r = toolError(
      new HttpProblem(403, "forbidden", "Permission denied", "Missing permission ari:update_rate", {
        missing: "ari:update_rate",
        reason: "no_grant",
      }),
      {
        orgId: "o",
        apiKeyId: "k",
        serviceAccountId: "s",
        name: "Claude",
        scopes: ["read_only"],
        createdBy: null,
        surface: "mcp",
        oauth: false,
      },
    );
    expect(r.isError).toBe(true);
    const text = (r.content[0] as { text: string }).text;
    expect(text).toContain("ari:update_rate");
    expect(text).toContain("Read only");
    expect(text).toContain("Prices & availability");
  });
});
