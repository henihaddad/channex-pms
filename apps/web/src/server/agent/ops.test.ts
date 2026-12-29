import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { isPermission } from "@pms/authz";
import { apiKeyPermissions, API_KEY_ACCESS_LEVELS } from "@pms/core";
import { PERMISSIONS } from "@pms/authz";
import { z } from "zod";
import { createReservation, OPS, setPrices } from "./ops";
import { opPaths } from "../../api/openapi";
import { propertyInputSchema } from "../../api/schemas";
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
        "get_booking_rules",
        "set_booking_rules",
        "get_price_suggestions",
        "explain_price",
        "put_prices_back",
        "apply_price_suggestions",
        "set_smart_pricing",
        "list_opportunities",
        "take_opportunity",
        "undo_change",
        "get_fees",
        "set_fees",
        "assign_room",
        "change_reservation_dates",
        "list_reservations",
        "get_reservation",
        "quote_stay",
        "create_reservation",
        "list_money_due",
        "ask_guest_to_pay",
        "set_arrival_time",
        "tell_cleaners",
        "find_guests",
        "get_guest",
        "get_guest_contact",
        "add_guest_note",
        "set_do_not_host_again",
        "cancel_reservation",
        "list_double_bookings",
        "find_other_places",
        "move_reservation",
        "combine_listings",
        "list_booking_requests",
        "answer_booking_request",
        "list_conversations",
        "read_conversation",
        "start_conversation",
        "send_message",
        "cancel_message",
        "agree_hours",
        "report_problem",
        "add_note",
        "get_automatic_answers",
        "set_automatic_answers",
        "try_automatic_answer",
        "hold_automatic_answer",
        "write_in_guide",
        "list_reviews",
        "reply_to_review",
        "list_reports",
        "run_report",
        "list_cleans",
        "get_clean",
        "assign_clean",
        "add_clean",
        "skip_clean",
        "set_regular_cleaner",
        "list_repairs",
        "open_repair",
        "update_repair",
        "list_channels",
        "list_calendar_links",
        "add_calendar_link",
        "get_sync_health",
        "get_today",
        "connect_airbnb",
        "list_airbnb_listings",
        "import_airbnb_listing",
        "activate_channel",
        "pause_channel",
        "resume_channel",
        "load_earlier_reservations",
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

  it("asked only what it would do, a write is not on record as done", () => {
    const asks = OPS.filter((o) => "confirm" in o.schema.shape || "dryRun" in o.schema.shape);
    expect(asks.length).toBeGreaterThan(3);
    for (const o of asks) {
      expect(o.looks?.({ confirm: false, dryRun: true }), o.name).toBe(true);
      expect(o.looks?.({ confirm: true, dryRun: false }), o.name).toBe(false);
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

  it("the SDK has a method for every operation", () => {
    const sdk = readFileSync(resolve(web, "../../packages/sdk/src/index.ts"), "utf8");
    // the SDK writes `/api/v1/reservations/${id}/room` where the operation says {id}
    const reached = new Set(
      [...sdk.matchAll(/["`](\/api\/v1\/[^"`]+)["`]/g)].map((m) =>
        m[1]!.replace(/\$\{id\}/g, "{id}"),
      ),
    );
    for (const o of OPS) expect(reached.has(o.rest.path), `${o.name}: ${o.rest.path}`).toBe(true);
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

describe("an amount nobody gave (spec 14 §14.8)", () => {
  const nights = {
    propertyId: "01890a5d-ac96-774b-bcce-b302099a8057",
    firstNight: "2027-01-01",
    lastNight: "2027-01-02",
  };
  const price = (priceMinor: unknown) => setPrices.schema.safeParse({ ...nights, priceMinor });

  it("is refused, never read as nothing", () => {
    for (const nobody of [null, "", "  ", false, [], undefined, "a lot"])
      expect(price(nobody).success, JSON.stringify(nobody)).toBe(false);
    expect(price(12_000).data?.priceMinor).toBe(12_000);
    expect(price("12000").data?.priceMinor).toBe(12_000);
    expect(price(0).data?.priceMinor).toBe(0);

    // one that may be left out may not be nothing either
    const refused = (stay: unknown) =>
      createReservation.schema.safeParse(stay).error?.issues.map((i) => i.path[0]);
    expect(refused({ totalMinor: null })).toContain("totalMinor");
    expect(refused({ totalMinor: 25_000 })).not.toContain("totalMinor");
    expect(refused({})).not.toContain("totalMinor");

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
    const stay = z.toJSONSchema(createReservation.schema, { io: "input" });
    expect(stay.properties?.totalMinor).toMatchObject({ type: "integer" });
    expect(stay.required).not.toContain("totalMinor");
    expect(stay.required).not.toContain("children");
  });
});
