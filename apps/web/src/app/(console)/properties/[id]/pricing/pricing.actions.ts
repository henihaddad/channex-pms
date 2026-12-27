"use server";

import { revalidatePath } from "next/cache";
import { DrizzleRateImportRepository } from "@pms/db";
import { limitsOf, percentOf, textOf } from "@/server/fields";
import { propertyCurrency } from "@/server/property-currency";
import { importRateFile, type RateFileAnswer } from "@/server/rate-file";
import { withPermission } from "@/server/with-permission";

const propertyScope = {
  scope: "property" as const,
  resolveScope: (fd: FormData) => ({ kind: "property" as const, id: String(fd.get("propertyId")) }),
};

/** The fields `map.<listing>` of a form over the matches there were; an empty one takes it away. */
function matchesIn(fd: FormData, before: Record<string, string>): Record<string, string> {
  const typed = [...fd.entries()].flatMap(([k, v]) =>
    k.startsWith("map.") ? [[k.slice(4), String(v).trim()] as const] : [],
  );
  return Object.fromEntries(
    Object.entries({ ...before, ...Object.fromEntries(typed) }).filter(([, plan]) => plan !== ""),
  );
}

/** Which engine prices this property, its guard rails and its mapping (spec 06 §6.5b). */
export const saveRateImportAction = withPermission<[FormData], void>(
  "yield_rule:update",
  propertyScope,
  async (ctx, fd) => {
    const propertyId = textOf(fd, "propertyId");
    const repo = new DrizzleRateImportRepository(ctx.tx, ctx.orgId);
    const stored = await repo.get(propertyId);
    const hold = textOf(fd, "holdHours");
    const provider = textOf(fd, "provider") || "csv";
    await repo.save(propertyId, {
      ...stored,
      provider,
      providerRef: textOf(fd, "providerRef") || null,
      // a file is given by hand: there is nobody to ask for it at night
      enabled: provider !== "csv" && fd.get("schedule") === "nightly",
      autoApply: fd.get("autoApply") === "on",
      guardRails: {
        ...limitsOf(fd, await propertyCurrency(ctx, propertyId)),
        maxChangeBps: percentOf(fd, "maxChangePercent"),
      },
      holdHours: hold === "" ? 48 : Math.max(0, Math.round(Number(hold))),
      mapping: matchesIn(fd, stored.mapping),
    });
    revalidatePath(`/properties/${propertyId}/pricing`);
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

/** Read an export, then show what it would change or write it. A mistyped file writes nothing (BULK-1). */
export const importRatesAction = withPermission<[FormData], RateFileAnswer>(
  "ari:bulk_execute",
  propertyScope,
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
