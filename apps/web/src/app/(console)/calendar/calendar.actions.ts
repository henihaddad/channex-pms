"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { Id, parseSignedPercentBps, validateSeason } from "@pms/core";
import {
  DrizzleRateImportRepository,
  DrizzleSeasonRepository,
  loadStays,
  saveNightNotes,
  type GridLink,
} from "@pms/db";
import type { OnTheBooks } from "@/components/calendar-shared";
import type { FormAnswer } from "@/components/checked-form";
import { savePricingRules } from "@/server/fees";
import { fieldsOf } from "@/server/fields";
import { propertyCurrency } from "@/server/property-currency";
import { repriceProperty } from "@/server/smart-pricing";
import { withPermission } from "@/server/with-permission";

const iso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const staysInput = z.object({
  from: iso,
  to: iso,
  propertyIds: z.array(z.string().uuid()).max(500),
});

/**
 * The bookings and blocks behind the calendar's bars (CAL-2a), what linked listings sold, and the
 * guests of linked sites with what this person can do about them.
 */
export const loadStaysAction = withPermission<[z.infer<typeof staysInput>], OnTheBooks>(
  "booking:read",
  { scope: "organization", schema: staysInput, audit: false },
  async (ctx, q) => {
    const nights = { dateFrom: q.from, dateTo: q.to, propertyIds: q.propertyIds };
    const { blocks, elsewhere, ...books } = await loadStays(ctx.tx, nights);
    const link = (x: GridLink, id: string) => ({
      ...x,
      mayOpen: ctx.can("channel:read", { kind: "property", id }),
      mayTypeIn: ctx.can("booking:create", { kind: "property", id }),
    });
    return {
      ...books,
      blocks: blocks.map((b) => ({ ...b, link: b.link && link(b.link, b.propertyId) })),
      elsewhere: elsewhere.map((g) => ({ ...g, link: link(g.link, g.propertyId) })),
    };
  },
);

const notesInput = z.object({
  propertyId: z.string().uuid(),
  notes: z
    .array(z.object({ ratePlanId: z.string().uuid(), date: iso, body: z.string().max(500) }))
    .max(400),
});

/** A private note on the selected nights, seen by the team and never sent to a channel. */
export const saveNightNotesAction = withPermission<[z.infer<typeof notesInput>], void>(
  "ari:update_restriction",
  {
    scope: "property",
    schema: notesInput,
    resolveScope: (i) => ({ kind: "property", id: i.propertyId }),
  },
  async (ctx, i) => saveNightNotes(ctx.tx, i.propertyId, i.notes),
);

const propertyScope = {
  scope: "property" as const,
  resolveScope: (fd: FormData) => ({ kind: "property" as const, id: String(fd.get("propertyId")) }),
};

/**
 * "Pricing & availability" (spec 06 §6.6): how suggested prices are rounded, and where an outside
 * pricing engine is connected, whether it may apply its prices and within what limits.
 */
export const savePricingDefaultsAction = withPermission<[FormAnswer, FormData], FormAnswer>(
  "yield_rule:update",
  {
    scope: "property",
    resolveScope: (_, fd) => propertyScope.resolveScope(fd),
    auditInput: (_, fd) => fd,
    refused: (error) => ({ error }),
  },
  async (ctx, _before, fd) => {
    const propertyId = String(fd.get("propertyId"));
    await savePricingRules(ctx, propertyId, { rounding: fd.get("rounding") });
    // the form asks about an outside engine only where one is connected
    if (fd.has("tips")) {
      const imports = new DrizzleRateImportRepository(ctx.tx, ctx.orgId);
      const stored = await imports.get(propertyId);
      const mode = String(fd.get("tips"));
      const typed = await fieldsOf(ctx, fd);
      const limits = typed.limits(await propertyCurrency(ctx, propertyId));
      await imports.save(propertyId, {
        ...stored,
        enabled: mode !== "off",
        autoApply: mode === "auto",
        guardRails: { ...stored.guardRails, ...limits },
      });
    }
    revalidatePath("/calendar/settings");
    return { saved: true };
  },
);

/** "+ Add a season": a named range of nights on this listing (spec 06 §6.6). */
export const addSeasonAction = withPermission<[FormData], { errors: string[] }>(
  "yield_rule:update",
  propertyScope,
  async (ctx, fd) => {
    const input = {
      name: String(fd.get("name") ?? ""),
      ranges: [{ from: String(fd.get("from") ?? ""), to: String(fd.get("to") ?? "") }],
      colour: String(fd.get("colour") || "#94a3b8"),
      upliftBps: parseSignedPercentBps(String(fd.get("uplift") ?? "")),
    };
    const errors = validateSeason(input);
    if (errors.length > 0) return { errors };
    const propertyId = String(fd.get("propertyId"));
    await new DrizzleSeasonRepository(ctx.tx, ctx.orgId).add({
      id: Id.next(),
      propertyId,
      ...input,
    });
    await repriceProperty(ctx, propertyId);
    revalidatePath("/calendar");
    return { errors: [] };
  },
);

export const removeSeasonAction = withPermission<[FormData], void>(
  "yield_rule:update",
  propertyScope,
  async (ctx, fd) => {
    const propertyId = String(fd.get("propertyId"));
    await new DrizzleSeasonRepository(ctx.tx, ctx.orgId).remove(
      String(fd.get("seasonId")),
      propertyId,
    );
    await repriceProperty(ctx, propertyId);
    revalidatePath("/calendar");
  },
);
