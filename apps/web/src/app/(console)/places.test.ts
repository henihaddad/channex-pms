import { describe, expect, it } from "vitest";
import { evaluate, evaluateOwnRows, SYSTEM_ROLES, type Permission, type RoleKey } from "@pms/authz";
import type { Access } from "@/server/access";
import type { NavSectionDef } from "./console-shell";
import { firstSettingsPage, homeOf, opens, openSections } from "./places";

const org = { kind: "organization", id: "org" } as const;
/** Somebody with one role for the whole company; without one, a person whose grant has ended. */
function as(role: RoleKey | null): Access {
  const reading = {
    grants: role ? [{ role, scope: org }] : [],
    graph: { orgId: org.id, groupProperties: new Map<string, Set<string>>() },
  };
  const can = (permission: Permission) => {
    const d = evaluate({ ...reading, permission, target: org });
    return d.allow && !d.rowFilter;
  };
  return { can, own: (p) => can(p) || evaluateOwnRows({ ...reading, permission: p }).allow };
}
const section = (href: string, ...tabs: string[]): NavSectionDef => ({
  item: { href, label: href },
  firstTab: "First",
  tabs: tabs.map((tab) => ({ href: tab, label: `tab ${tab}` })),
});

describe("where a person starts (RBAC-11)", () => {
  it("sends everybody to the page their work is on", () => {
    const homes = Object.fromEntries(SYSTEM_ROLES.map((r) => [r, homeOf(as(r))]));
    expect(homes).toEqual({
      ...{ org_owner: "/", org_admin: "/", portfolio_manager: "/", property_manager: "/" },
      ...{ revenue_manager: "/", reservations_agent: "/", ops_coordinator: "/" },
      ...{ guest_relations: "/", finance: "/", viewer: "/" },
      ...{ cleaner: "/cleaner", maintenance_tech: "/maintenance", owner: "/owner" },
    });
    expect(homeOf(as(null))).toBeNull();
  });
});

describe("the menu for one person", () => {
  const menu = [
    section("/", "/opportunities"),
    section("/reservations", "/reservations/guests"),
    section("/operations", "/maintenance", "/operations/blocks"),
    section("/owners", "/owners/statements"),
  ];
  const links = (role: RoleKey) =>
    openSections(as(role), menu).map((s) => [s.item.href, ...s.tabs.map((tab) => tab.href)]);

  it("is whole for an owner of the company, and shows a contractor their repairs only", () => {
    expect(links("org_owner").flat()).toEqual(
      menu.flatMap((s) => [s.item.href, ...s.tabs.map((x) => x.href)]),
    );
    const [only, ...others] = openSections(as("maintenance_tech"), menu);
    expect(others).toEqual([]);
    expect(only).toMatchObject({
      item: { href: "/maintenance", label: "tab /maintenance" },
      tabs: [],
    });
  });

  it("leads a section whose own page is closed to its first page that opens", () => {
    // finance reads what repairs cost, and has no business with the cleaning board
    expect(links("finance")).toContainEqual(["/maintenance"]);
    expect(links("guest_relations").flat()).not.toContain("/owners");
  });

  it("opens no list of bookings or guests for a cleaner, a contractor, an owner or a viewer", () => {
    for (const role of ["cleaner", "maintenance_tech", "owner", "viewer"] as const)
      for (const href of ["/reservations", "/reservations/guests", "/inbox", "/owners"])
        expect(opens(as(role), href), `${role} ${href}`).toBe(false);
  });

  it("shows Settings to whoever can open one of its pages, and starts there", () => {
    expect(firstSettingsPage(as("org_owner"))).toBe("/settings/organization");
    expect(opens(as("cleaner"), "/settings")).toBe(false);
    for (const role of SYSTEM_ROLES)
      expect(opens(as(role), "/settings")).toBe(firstSettingsPage(as(role)) !== null);
  });
});
