import { describe, expect, it } from "vitest";
import { Id, type GrantRecord } from "@pms/core";
import { evaluated, overTheWhole } from "./identity.js";

const ORG = Id.parse("01a2be25-5b3e-722d-963b-904d25202161");
const PLACE = Id.parse("01a2be25-7246-775c-a9d7-38c522646194");
const NOW = "2026-12-28T12:00:00Z";

const held = (roleKey: string | null, more: Partial<GrantRecord> = {}) => ({
  roleKey,
  scopeType: "organization" as const,
  scopeId: ORG,
  overrides: null,
  expiresAt: null,
  ...more,
});
const may = (...grants: ReturnType<typeof held>[]) => overTheWhole(evaluated(grants), ORG, NOW);

describe("overTheWhole: what a key, an app or a mailed report may do for a person", () => {
  it("is a right held in full for the whole organization", () => {
    expect(may(held("org_admin"))("booking:read")).toBe(true);
    expect(may(held("org_admin"))("billing:manage")).toBe(false);
  });

  it("is never a right for one's own rows only: a key would read everybody's with it", () => {
    for (const role of ["cleaner", "maintenance_tech", "owner"])
      expect(may(held(role))("booking:read"), role).toBe(false);
    // a second role that holds it in full lifts the limit
    expect(may(held("cleaner"), held("finance"))("booking:read")).toBe(true);
  });

  it("is never a right in one place, nor one that has run out", () => {
    const here = held("property_manager", { scopeType: "property", scopeId: PLACE });
    expect(may(here)("booking:read")).toBe(false);
    expect(may(held("org_admin", { expiresAt: "2026-12-28T11:59:00Z" }))("booking:read")).toBe(
      false,
    );
  });

  it("is, with a role made here, what that role says and no more", () => {
    const own = held(null, { overrides: { allow: ["report:read"], deny: [] } });
    expect(may(own)("report:read")).toBe(true);
    expect(may(own)("booking:read")).toBe(false);
  });
});
