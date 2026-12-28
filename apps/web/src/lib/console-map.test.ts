import { describe, expect, it } from "vitest";
import { SYSTEM_ROLE_TABLE, type RoleKey } from "@pms/authz";
import { closedDoors, doorOf, menuFor, opens, startPage, type MyRights } from "./console-map";

const role = (key: RoleKey): MyRights => {
  const r = SYSTEM_ROLE_TABLE[key];
  return {
    may: (p) => r.allow.has(p) && !r.rowFilter.has(p) && !r.maxScope.has(p),
    own: (p) => r.allow.has(p) && r.rowFilter.has(p),
  };
};
const s = (href: string, ...tabs: string[]) => ({
  item: { href, label: `${href} section`, badge: 3 },
  tabs: tabs.map((t) => ({ href: t, label: t })),
});

describe("which pages open for whom (spec 02 §2.4a)", () => {
  it("follows the closest page above an address, whatever it asks", () => {
    const finance = role("finance");
    expect(opens(finance, "/reservations/0197?tab=folio")).toBe(true);
    expect(opens(finance, "/reservations/quotes/new")).toBe(false);
    expect(opens(finance, "/owners/statements/0197")).toBe(true);
    expect(opens(finance, "/inbox?view=mine")).toBe(false);
    expect(opens(role("viewer"), "/shortcuts")).toBe(true);
  });

  it("finds the page an address belongs to, one thing of a list included", () => {
    const id = "01a2bd40-a9df-7662-b6da-5d24d3b471b0";
    expect(doorOf("/?day=2")).toBe("/");
    expect(doorOf(`/properties/${id}/pricing?tab=2`)).toBe("/properties/*/pricing");
    expect(doorOf(`/reservations/${id}#money`)).toBe("/reservations");
    expect(doorOf(`/reservations/quotes/${id}`)).toBe("/reservations/quotes/*");
    expect(doorOf("/account")).toBeNull();
    // whoever reads quotes and cannot make one finds no way into one
    expect(opens(role("finance"), "/reservations/quotes")).toBe(true);
    expect(opens(role("finance"), `/reservations/quotes/${id}`)).toBe(false);
  });

  it("closes nothing to an owner of the organization", () => {
    expect(closedDoors(role("org_owner"))).toEqual([]);
    expect(closedDoors(role("property_manager"))).toContain("/settings/billing");
    expect(closedDoors(role("cleaner"))).toContain("/");
  });

  it("does not take a right to one's own things for a right to all of them", () => {
    for (const key of ["cleaner", "maintenance_tech", "viewer"] as const)
      expect(opens(role(key), "/reservations"), key).toBe(false);
    expect(opens(role("cleaner"), "/properties")).toBe(false);
  });

  it("opens the repairs to whoever has some, or may report one", () => {
    expect(opens(role("maintenance_tech"), "/maintenance")).toBe(true);
    expect(opens(role("reservations_agent"), "/maintenance")).toBe(true);
    // a cleaner reports from their own page, about the home they are in
    expect(opens(role("cleaner"), "/maintenance")).toBe(false);
    expect(opens(role("revenue_manager"), "/maintenance")).toBe(false);
  });

  it("starts everybody on a page that opens for them", () => {
    expect(startPage(role("org_owner"))).toBe("/");
    expect(startPage(role("viewer"))).toBe("/");
    expect(startPage(role("cleaner"))).toBe("/cleaner");
    expect(startPage(role("maintenance_tech"))).toBe("/maintenance");
  });

  it("leaves out what does not open, and starts a section on the first page that does", () => {
    const sections = [
      s("/", "/opportunities"),
      s("/inbox", "/inbox/templates", "/reviews"),
      s("/operations", "/operations/cleaners", "/maintenance"),
      s("/properties"),
    ];
    const menu = (key: RoleKey) =>
      menuFor(role(key), sections).map((x) => [x.item.label, x.item.href, x.tabs.length]);
    expect(menu("org_owner")).toEqual([
      ["/ section", "/", 1],
      ["/inbox section", "/inbox", 2],
      ["/operations section", "/operations", 2],
      ["/properties section", "/properties", 0],
    ]);
    // the only page left in a section gives it its name, and the count of the closed one goes
    expect(menuFor(role("viewer"), sections)[1]).toEqual({
      item: { href: "/reviews", label: "/reviews" },
      firstTab: "/reviews",
      tabs: [],
    });
    expect(menu("maintenance_tech")).toEqual([["/maintenance", "/maintenance", 0]]);
    expect(menu("cleaner")).toEqual([]);
  });
});
