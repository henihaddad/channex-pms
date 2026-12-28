"use server";

import {
  closesNights,
  placeOf,
  repairPlaces,
  repairsDesk,
  reportRepair,
  saveRepair,
  type RepairAnswer,
  type RepairPlaces,
  type RepairsDesk,
} from "@/server/maintenance";
import { withPermission } from "@/server/with-permission";

/** The repairs of the house, or the ones somebody was given (spec 08 §8.8). */
export const loadRepairs = withPermission<[{ done: boolean }], RepairsDesk>(
  "maintenance:read",
  { scope: "organization", narrows: ["own"], audit: false },
  (ctx, { done }) => repairsDesk(ctx, done),
);

export const loadRepairPlaces = withPermission<[], RepairPlaces>(
  "maintenance:create",
  { scope: "organization", also: () => "unit:read", audit: false },
  (ctx) => repairPlaces(ctx),
);

/** A problem somebody of the team writes down. Taking nights off sale for it is a right of its own. */
export const reportRepairAction = withPermission<[RepairAnswer | null, FormData], RepairAnswer>(
  "maintenance:create",
  {
    scope: "property",
    resolveScope: (_, fd) => ({ kind: "property", id: placeOf(fd).propertyId }),
    also: (_, fd) => (closesNights(fd) ? ["unit:read", "block:manage"] : "unit:read"),
    subject: (_, fd) => ({ kind: "maintenance_issue", id: placeOf(fd).unitId ?? "property" }),
    auditInput: (_, fd) => fd,
  },
  (ctx, _, fd) => reportRepair(ctx, fd),
);

export const saveRepairAction = withPermission<[RepairAnswer | null, FormData], RepairAnswer>(
  "maintenance:update",
  {
    scope: "organization",
    narrows: ["own"],
    subject: (_, fd) => ({ kind: "maintenance_issue", id: String(fd.get("repairId")) }),
    auditInput: (_, fd) => fd,
  },
  (ctx, _, fd) => saveRepair(ctx, fd),
);
