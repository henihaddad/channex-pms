import { describe, expect, it } from "vitest";
import { Id, type GrantRecord } from "@pms/core";
import { mayEverywhere } from "./held-grants.js";

const ORG = Id.parse("01a2be25-5b3e-722d-963b-904d25202161");
const LISTING = Id.parse("01a2be25-7246-775c-a9d7-38c522646194");
const NOW = "2026-12-28T12:00:00Z";

const grant = (roleKey: string, more: Partial<GrantRecord> = {}): GrantRecord =>
  ({
    id: "01a2be25-7253-7128-aac6-25cddf1c4048",
    orgId: ORG,
    subjectType: "user",
    subjectId: "01a2be25-725b-720b-ac97-efe4b947381a",
    roleKey,
    customRoleId: null,
    scopeType: "organization",
    scopeId: ORG,
    overrides: null,
    expiresAt: null,
    createdBy: null,
    ...more,
  }) as GrantRecord;

describe("mayEverywhere: what a key, an app or a mailed report may do for a person", () => {
  it("is a right held in full for the whole organization", () => {
    expect(mayEverywhere([grant("org_admin")], ORG, "booking:read", NOW)).toBe(true);
    expect(mayEverywhere([grant("org_admin")], ORG, "billing:manage", NOW)).toBe(false);
  });

  it("is never a right for one's own rows only: a key would read everybody's with it", () => {
    for (const role of ["cleaner", "maintenance_tech", "viewer"])
      expect(mayEverywhere([grant(role)], ORG, "booking:read", NOW), role).toBe(false);
    // a second role that holds it in full lifts the limit
    expect(mayEverywhere([grant("cleaner"), grant("finance")], ORG, "booking:read", NOW)).toBe(
      true,
    );
  });

  it("is never a right in one listing", () => {
    const here = grant("property_manager", { scopeType: "property", scopeId: LISTING });
    expect(mayEverywhere([here], ORG, "booking:read", NOW)).toBe(false);
  });
});
