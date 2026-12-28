import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { PERMISSIONS, SYSTEM_ROLES } from "./catalogue.js";
import { evaluate, evaluateOwnRows, type Grant, type ScopeGraph } from "./evaluate.js";
import { SYSTEM_ROLE_TABLE } from "./roles.js";

const ORG = "org-1";
const graph: ScopeGraph = {
  orgId: ORG,
  groupProperties: new Map([
    ["lisbon", new Set(["alfama", "chiado"])],
    ["algarve", new Set(["lagos"])],
    ["silva-family", new Set(["alfama", "lagos"])],
  ]),
};
const prop = (id: string) => ({ kind: "property" as const, id });
const group = (id: string) => ({ kind: "group" as const, id });
const org = { kind: "organization" as const, id: ORG };

const roleArb = fc.constantFrom(...SYSTEM_ROLES);
const scopeArb = fc.constantFrom(
  org,
  group("lisbon"),
  group("algarve"),
  prop("alfama"),
  prop("lagos"),
);
const permArb = fc.constantFrom(...PERMISSIONS);

describe("evaluate", () => {
  it("denies by default and on unknown permissions", () => {
    expect(
      evaluate({ grants: [], permission: "booking:read", target: prop("alfama"), graph }).allow,
    ).toBe(false);
    const d = evaluate({
      grants: [{ role: "org_owner", scope: org }],
      permission: "nope:x",
      target: org,
      graph,
    });
    expect(d).toMatchObject({ allow: false, reason: "unknown_permission" });
  });

  it("cascades down the scope graph along any path", () => {
    const grants: Grant[] = [{ role: "portfolio_manager", scope: group("silva-family") }];
    expect(
      evaluate({ grants, permission: "booking:read", target: prop("alfama"), graph }).allow,
    ).toBe(true);
    expect(
      evaluate({ grants, permission: "booking:read", target: prop("lagos"), graph }).allow,
    ).toBe(true);
    expect(
      evaluate({ grants, permission: "booking:read", target: prop("chiado"), graph }),
    ).toMatchObject({ allow: false, reason: "scope" });
  });

  it("deny overrides win at any level", () => {
    const grants: Grant[] = [
      { role: "org_owner", scope: org },
      { role: "viewer", scope: prop("alfama"), overrides: { deny: ["booking:read"] } },
    ];
    expect(
      evaluate({ grants, permission: "booking:read", target: prop("alfama"), graph }),
    ).toMatchObject({ allow: false, reason: "denied" });
    expect(
      evaluate({ grants, permission: "booking:read", target: prop("chiado"), graph }).allow,
    ).toBe(true);
  });

  it("allow overrides unlock grantable permissions", () => {
    const grants: Grant[] = [
      {
        role: "reservations_agent",
        scope: prop("alfama"),
        overrides: { allow: ["ari:update_availability"] },
      },
    ];
    expect(
      evaluate({ grants, permission: "ari:update_availability", target: prop("alfama"), graph })
        .allow,
    ).toBe(true);
    expect(
      evaluate({ grants, permission: "ari:update_rate", target: prop("alfama"), graph }).allow,
    ).toBe(false);
  });

  it("expired grants are ignored", () => {
    const grants: Grant[] = [{ role: "org_owner", scope: org, expiresAt: "2026-01-01T00:00:00Z" }];
    expect(
      evaluate({ grants, permission: "org:read", target: org, graph, now: "2026-02-01T00:00:00Z" })
        .allow,
    ).toBe(false);
    expect(
      evaluate({ grants, permission: "org:read", target: org, graph, now: "2025-12-01T00:00:00Z" })
        .allow,
    ).toBe(true);
  });

  it("reports step-up and row filters", () => {
    expect(
      evaluate({
        grants: [{ role: "finance", scope: org }],
        permission: "payout:execute",
        target: org,
        graph,
      }),
    ).toMatchObject({ allow: true, stepUp: true });
    expect(
      evaluate({
        grants: [{ role: "owner", scope: prop("alfama") }],
        permission: "statement:read_own",
        target: prop("alfama"),
        graph,
      }),
    ).toMatchObject({ allow: true, rowFilter: "own" });
    // an unfiltered grant elsewhere lifts the filter
    const both: Grant[] = [
      { role: "owner", scope: prop("alfama") },
      { role: "org_admin", scope: org },
    ];
    expect(
      evaluate({ grants: both, permission: "booking:read", target: prop("alfama"), graph }),
    ).toMatchObject({ allow: true });
    expect(
      evaluate({ grants: both, permission: "booking:read", target: prop("alfama"), graph }),
    ).not.toHaveProperty("rowFilter");
  });

  it("max-scope cells do not apply from an organization-wide grant", () => {
    const orgWide: Grant[] = [{ role: "portfolio_manager", scope: org }];
    expect(
      evaluate({ grants: orgWide, permission: "member:invite", target: prop("alfama"), graph })
        .allow,
    ).toBe(false);
    const grouped: Grant[] = [{ role: "portfolio_manager", scope: group("lisbon") }];
    expect(
      evaluate({ grants: grouped, permission: "member:invite", target: prop("alfama"), graph })
        .allow,
    ).toBe(true);
  });

  it("agrees with the role table for every (role, permission) at the role's own scope", () => {
    for (const role of SYSTEM_ROLES) {
      const def = SYSTEM_ROLE_TABLE[role];
      for (const permission of PERMISSIONS) {
        const d = evaluate({
          grants: [{ role, scope: org }],
          permission,
          target: prop("alfama"),
          graph,
        });
        const expected = def.allow.has(permission) && !def.maxScope.has(permission);
        expect(d.allow, `${role} ${permission}`).toBe(expected);
        if (d.allow) expect(d.stepUp).toBe(def.stepUp.has(permission));
      }
    }
  });

  it("never allows a permission no covering grant carries (property)", () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ role: roleArb, scope: scopeArb }), { maxLength: 4 }),
        permArb,
        scopeArb,
        (grants, permission, target) => {
          const d = evaluate({ grants, permission, target, graph });
          if (d.allow) {
            expect(grants.some((g) => SYSTEM_ROLE_TABLE[g.role].allow.has(permission))).toBe(true);
          }
        },
      ),
    );
  });
});

describe("evaluateOwnRows: own rows are theirs wherever the grant lies", () => {
  const own = (grants: Grant[], permission: string) =>
    evaluateOwnRows({ grants, permission, graph, now: "2026-12-28T12:00:00Z" });

  it("opens for a cleaner of one listing or one group, and says that it is their own rows only", () => {
    for (const scope of [org, group("lisbon"), prop("lagos")])
      expect(own([{ role: "cleaner", scope }], "turnover:read_own")).toMatchObject({
        allow: true,
        rowFilter: "own",
      });
  });

  it("is the whole list for somebody who may see the whole organization", () => {
    const d = own([{ role: "ops_coordinator", scope: org }], "maintenance:read");
    expect(d).toMatchObject({ allow: true });
    expect(d).not.toHaveProperty("rowFilter");
  });

  it("is own rows for somebody who holds the full right in a part of the organization only", () => {
    expect(
      own([{ role: "ops_coordinator", scope: group("lisbon") }], "maintenance:read"),
    ).toMatchObject({ allow: true, rowFilter: "own" });
  });

  it("stays closed without the right, after its end, and where it was taken away", () => {
    expect(own([{ role: "cleaner", scope: org }], "statement:read_own").allow).toBe(false);
    expect(
      own(
        [{ role: "cleaner", scope: prop("lagos"), expiresAt: "2026-12-01T00:00:00Z" }],
        "turnover:read_own",
      ).allow,
    ).toBe(false);
    expect(
      own(
        [
          { role: "cleaner", scope: group("lisbon") },
          { role: "cleaner", scope: prop("lagos"), overrides: { deny: ["turnover:read_own"] } },
        ],
        "turnover:read_own",
      ),
    ).toMatchObject({ allow: false, reason: "denied" });
  });

  it("allows exactly what one of the grants allows where it lies (property)", () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ role: roleArb, scope: scopeArb }), { maxLength: 4 }),
        permArb,
        (grants, permission) => {
          const there = [org, ...grants.map((g) => g.scope)].map((target) =>
            evaluate({ grants, permission, target, graph }),
          );
          const d = own(grants, permission);
          expect(d.allow).toBe(there.some((x) => x.allow));
          // unfiltered only for somebody who may see the rows of the whole organization
          const everything = there[0];
          if (d.allow && !d.rowFilter)
            expect(everything).toEqual({ allow: true, stepUp: d.stepUp });
        },
      ),
    );
  });
});
