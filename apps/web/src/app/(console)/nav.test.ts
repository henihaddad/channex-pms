import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { evaluate, SYSTEM_ROLES, type Permission, type SystemRole } from "@pms/authz";
import { describe, expect, it } from "vitest";
import { homeOf } from "@/server/home";
import type { MyRights } from "@/server/my-rights";
import type { NavSectionDef } from "./console-shell";
import { firstSettings, opens, openSections, OWN_PAGES, PAGE_NEEDS } from "./nav";

const ORG = "org";
/** What somebody with this role may do for the whole organization; with `own`, also for their own rows. */
const may =
  (role: SystemRole, own = false) =>
  (permission: Permission): boolean => {
    const d = evaluate({
      grants: [{ role, scope: { kind: "organization", id: ORG } }],
      permission,
      target: { kind: "organization", id: ORG },
      graph: { orgId: ORG, groupProperties: new Map() },
    });
    return d.allow && (own || !d.rowFilter);
  };
const rights = (role: SystemRole): MyRights => ({ may: may(role), mayOwn: may(role, true) });
const PAGES = Object.keys(PAGE_NEEDS);
const open = (role: SystemRole) => PAGES.filter((p) => opens(p, rights(role)));

const SETTINGS_OF_THE_COMPANY = [
  "/settings/members",
  "/settings/billing",
  "/settings/api",
  "/settings/plugins",
  "/settings/audit",
];
/**
 * What is closed to whom. Written out by hand on purpose: a change to the matrix (spec 02 §2.4) or
 * to the menu shows here as the pages somebody gains or loses.
 */
const CLOSED: Record<SystemRole, string[] | "everything"> = {
  org_owner: [],
  org_admin: ["/settings/billing"],
  portfolio_manager: SETTINGS_OF_THE_COMPANY,
  property_manager: ["/owners/payouts", ...SETTINGS_OF_THE_COMPANY],
  revenue_manager: [
    "/inbox",
    "/inbox/automation",
    "/inbox/templates",
    "/inbox/kpi",
    "/operations",
    "/maintenance",
    "/operations/crews",
    "/operations/blocks",
    "/properties/getting-in",
    "/financials",
    "/financials/transactions",
    "/financials/payment-plans",
    "/owners/payouts",
    "/owners/expenses",
    "/owners",
    "/owners/statements",
    ...SETTINGS_OF_THE_COMPANY,
  ],
  reservations_agent: [
    "/calendar",
    "/calendar/opportunities",
    "/calendar/pricing",
    "/calendar/rules",
    "/calendar/fees",
    "/calendar/settings",
    "/maintenance",
    "/operations/blocks",
    "/channels",
    "/channels/rooms",
    "/channels/calendars",
    "/booking-engine",
    "/sync-health",
    "/financials",
    "/financials/transactions",
    "/owners/payouts",
    "/owners/expenses",
    "/owners",
    "/owners/statements",
    "/reports/budgets",
    ...PAGES.filter((p) => p.startsWith("/settings/")),
  ],
  ops_coordinator: [
    "/inbox",
    "/inbox/automation",
    "/inbox/templates",
    "/reviews",
    "/inbox/kpi",
    "/calendar",
    "/calendar/opportunities",
    "/calendar/pricing",
    "/calendar/rules",
    "/calendar/fees",
    "/calendar/settings",
    "/channels",
    "/channels/rooms",
    "/channels/calendars",
    "/booking-engine",
    "/sync-health",
    "/financials",
    "/financials/transactions",
    "/financials/payment-plans",
    "/owners/payouts",
    "/owners",
    "/owners/statements",
    "/reports/budgets",
    ...SETTINGS_OF_THE_COMPANY,
  ],
  cleaner: "everything",
  maintenance_tech: "everything",
  guest_relations: [
    "/calendar",
    "/calendar/opportunities",
    "/calendar/pricing",
    "/calendar/rules",
    "/calendar/fees",
    "/calendar/settings",
    "/operations",
    "/maintenance",
    "/operations/crews",
    "/operations/blocks",
    "/channels",
    "/channels/rooms",
    "/channels/calendars",
    "/booking-engine",
    "/sync-health",
    "/financials",
    "/financials/transactions",
    "/financials/payment-plans",
    "/owners/payouts",
    "/owners/expenses",
    "/owners",
    "/owners/statements",
    "/reports/budgets",
    ...PAGES.filter((p) => p.startsWith("/settings/")),
  ],
  finance: [
    "/inbox",
    "/inbox/automation",
    "/inbox/templates",
    "/reviews",
    "/inbox/kpi",
    "/calendar/pricing",
    "/calendar/rules",
    "/calendar/fees",
    "/calendar/settings",
    "/operations",
    "/operations/crews",
    "/operations/blocks",
    "/properties/getting-in",
    "/channels",
    "/channels/rooms",
    "/channels/calendars",
    "/booking-engine",
    "/settings/members",
    "/settings/api",
    "/settings/plugins",
  ],
  owner: "everything",
  viewer: [
    "/inbox",
    "/inbox/automation",
    "/inbox/templates",
    "/inbox/kpi",
    "/reservations",
    "/reservations/check-in",
    "/reservations/guests",
    "/reservations/requests",
    "/reservations/unmapped",
    "/operations/blocks",
    "/properties/getting-in",
    "/financials",
    "/financials/transactions",
    "/owners/payouts",
    "/owners/expenses",
    "/owners",
    "/owners/statements",
    "/reports/budgets",
    ...SETTINGS_OF_THE_COMPANY,
  ],
};

describe("what the menu shows", () => {
  it.each(SYSTEM_ROLES)("to %s", (role) => {
    const closed = CLOSED[role];
    expect(open(role)).toEqual(
      closed === "everything" ? [] : PAGES.filter((p) => !closed.includes(p)),
    );
  });

  it("their own notifications to everybody but owners", () => {
    for (const role of SYSTEM_ROLES)
      expect([role, opens("/settings/notifications", rights(role))]).toEqual([
        role,
        role !== "owner",
      ]);
  });

  it("lists pages that exist", () => {
    for (const page of [...PAGES, ...Object.keys(OWN_PAGES)])
      expect(
        existsSync(
          fileURLToPath(new URL(`.${page === "/" ? "" : page}/page.tsx`, import.meta.url)),
        ),
        page,
      ).toBe(true);
  });

  it("goes by the page somebody can open where the section's own is closed to them", () => {
    const item = (href: string) => ({ href, label: href });
    const sections: NavSectionDef[] = [
      {
        item: item("/financials"),
        firstTab: "Overview",
        tabs: [item("/financials/transactions"), item("/owners/payouts"), item("/owners/expenses")],
      },
      { item: item("/owners"), tabs: [item("/owners/statements")] },
      { item: item("/reservations"), tabs: [item("/reservations/guests")] },
    ];
    expect(
      openSections(sections, rights("ops_coordinator")).map((s) => [
        s.item.href,
        s.tabs.map((x) => x.href),
      ]),
    ).toEqual([
      ["/owners/expenses", []],
      ["/reservations", ["/reservations/guests"]],
    ]);
  });
});

describe("where somebody lands", () => {
  const home = (role: SystemRole) => homeOf(rights(role));
  it("is the page their work is on", () => {
    for (const role of SYSTEM_ROLES)
      expect([role, home(role)]).toEqual([
        role,
        role === "owner"
          ? "/owner"
          : role === "cleaner" || role === "maintenance_tech"
            ? "/cleaner"
            : "/",
      ]);
  });

  it("is the bill while the account is suspended, for whoever can pay it", () => {
    const only = (...p: Permission[]): MyRights => {
      const has = (x: Permission) => p.includes(x);
      return { may: has, mayOwn: has };
    };
    expect(homeOf(only("billing:read"))).toBe("/settings/billing");
    expect(homeOf(only())).toBe("/settings");
    expect(firstSettings(only())).toBeNull();
  });

  it("in Settings is the company's page, and one's own for whoever runs no company", () => {
    expect(firstSettings(rights("org_owner"))).toBe("/settings/organization");
    expect(firstSettings(rights("reservations_agent"))).toBe("/settings/notifications");
    expect(firstSettings(rights("owner"))).toBeNull();
  });
});
