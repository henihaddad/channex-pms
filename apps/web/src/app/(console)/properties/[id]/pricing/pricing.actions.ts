"use server";

import { revalidatePath } from "next/cache";
import { DrizzleRateImportRepository } from "@pms/db";
import type { FormAnswer } from "@/components/checked-form";
import { fieldsOf, textOf } from "@/server/fields";
import { propertyCurrency } from "@/server/property-currency";
import { importRateFile, type RateFileAnswer } from "@/server/rate-file";
import { withPermission } from "@/server/with-permission";

const listingIn = (fd: FormData) => ({ kind: "property" as const, id: textOf(fd, "propertyId") });
const propertyScope = { scope: "property" as const, resolveScope: listingIn };

/** The fields `map.<listing>` of a form over the matches there were; an empty one takes it away. */
function matchesIn(fd: FormData, before: Record<string, string>): Record<string, string> {
  const typed = [...fd.entries()].flatMap(([k, v]) =>
    k.startsWith("map.") ? [[k.slice(4), String(v).trim()] as const] : [],
  );
  return Object.fromEntries(
    Object.entries({ ...before, ...Object.fromEntries(typed) }).filter(([, plan]) => plan !== ""),
  );
}

/** Which engine prices this property, its price limits and its matches (spec 06 §6.5b). */
export const saveRateImportAction = withPermission<[FormAnswer, FormData], FormAnswer>(
  "yield_rule:update",
  {
    scope: "property",
    resolveScope: (_, fd) => listingIn(fd),
    auditInput: (_, fd) => fd,
    refused: (error) => ({ error }),
  },
  async (ctx, _before, fd) => {
    const propertyId = textOf(fd, "propertyId");
    const repo = new DrizzleRateImportRepository(ctx.tx, ctx.orgId);
    const stored = await repo.get(propertyId);
    const { text, limits, percent } = await fieldsOf(ctx, fd);
    const provider = text("provider") || "csv";
    const hours = Number(text("holdHours") || 48);
    await repo.save(propertyId, {
      ...stored,
      provider,
      providerRef: text("providerRef") || null,
      // a file is given by hand: there is nobody to ask for it at night
      enabled: provider !== "csv" && text("schedule") === "nightly",
      autoApply: fd.get("autoApply") === "on",
      guardRails: {
        ...limits(await propertyCurrency(ctx, propertyId)),
        maxChangeBps: percent("maxChangePercent"),
      },
      holdHours: Number.isFinite(hours) ? Math.max(0, Math.round(hours)) : stored.holdHours,
      mapping: matchesIn(fd, stored.mapping),
    });
    revalidatePath(`/properties/${propertyId}/pricing`);
    return { saved: true };
  },
);

/** Which rate plan a listing in the file means. Nothing else of the settings changes with it. */
export const matchListingsAction = withPermission<[FormData], void>(
  "yield_rule:update",
  propertyScope,
  async (ctx, fd) => {
    const propertyId = textOf(fd, "propertyId");
    const repo = new DrizzleRateImportRepository(ctx.tx, ctx.orgId);
    const stored = await repo.get(propertyId);
    await repo.save(propertyId, { ...stored, mapping: matchesIn(fd, stored.mapping) });
    revalidatePath(`/properties/${propertyId}/pricing`);
  },
);

/** Read an export, then show what it would change, or write it. A mistyped file writes nothing (BULK-1). */
export const importRatesAction = withPermission<[FormData], RateFileAnswer>(
  "ari:bulk_execute",
  {
    ...propertyScope,
    // looking changes nothing, and the file itself may be a year of lines
    audit: (fd) => fd.get("apply") === "1",
    auditInput: (fd) => ({
      kind: "rate_import",
      override: fd.get("override") === "on",
      replaceHeld: fd.get("replaceHeld") === "on",
    }),
  },
  async (ctx, fd) => {
    const propertyId = textOf(fd, "propertyId");
    const answer = await importRateFile(ctx, propertyId, String(fd.get("csv") ?? ""), {
      override: fd.get("override") === "on",
      replaceHeld: fd.get("replaceHeld") === "on",
      apply: fd.get("apply") === "1",
    });
    if (answer.undoId) revalidatePath(`/properties/${propertyId}/pricing`);
    return answer;
  },
);
