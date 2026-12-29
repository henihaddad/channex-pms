"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import {
  contentCompleteness,
  createProperty,
  fromCsvRow,
  fromTemplate,
  Id,
  AMENITIES,
  normaliseAmenities,
  occupancyBps,
  propertyAttention,
  sectionWritten,
  repeatedName,
  type ContentCompleteness,
  type GuideSection,
  type Id as IdT,
  type PropertyAttention,
  type PropertyInput,
  type PropertyTemplate,
} from "@pms/core";
import {
  DrizzlePropertyRepository,
  RemotePropertyTaken,
  rawRows,
  sql,
  type PropertySummary,
  type PortfolioInventory,
  type PropertyVitals,
  inTurn,
} from "@pms/db";
import { localRatePlanTitle } from "@pms/jobs";
import { withPermission, type ActorCtx } from "@/server/with-permission";
import { propertyInputSchema } from "@/api/schemas";
import { container } from "@/server/container";
import { HttpProblem } from "@/server/errors";

export const listProperties = withPermission<[], PropertySummary[]>(
  "property:read",
  { scope: "organization", audit: false },
  (ctx) => new DrizzlePropertyRepository(ctx.tx, ctx.orgId).list(),
);

/** Days the portfolio view measures occupancy and ADR over: the coming month, as booked. */
const VITALS_DAYS = 30;

export type PortfolioRow = PropertySummary & {
  vitals: PropertyVitals;
  occupancyBps: number | null;
  attention: PropertyAttention;
};

/** The property list with the numbers the cards show (spec 03 §3.2a). */
export const loadPortfolio = withPermission<
  [],
  { rows: PortfolioRow[]; content: ContentCompleteness }
>("property:read", { scope: "organization", audit: false }, async (ctx) => {
  const c = await container();
  const repo = new DrizzlePropertyRepository(ctx.tx, ctx.orgId);
  const [list, vitals] = await inTurn([
    () => repo.list(),
    () => repo.vitals(c.clock.today("UTC").toString(), VITALS_DAYS),
  ]);
  const byId = new Map(vitals.map((v) => [v.propertyId, v]));
  const rows = list.flatMap((p) => {
    const v = byId.get(p.id);
    if (!v) return [];
    return [
      {
        ...p,
        vitals: v,
        occupancyBps: occupancyBps(v.nightsSold, v.nightsAvailable),
        attention: propertyAttention({
          state: p.state,
          unmappedBookings: v.unmappedBookings,
          failedCells: v.failedCells,
          provisioningError: p.provisioningError,
        }),
      },
    ];
  });
  const content = contentCompleteness(
    rows.map((r) => ({
      title: r.title,
      photos: r.vitals.photos,
      guidePublished: r.vitals.guides.some((g) => g.published),
      houseRulesWritten: r.vitals.guides.some((g) =>
        g.sections.some((s) => s.kind === "house_rules" && sectionWritten(s as GuideSection)),
      ),
      pricingRailsSet: r.vitals.pricingRailsSet,
    })),
  );
  return { rows, content };
});

export const listTemplates = withPermission<[], PropertyTemplate[]>(
  "template:read",
  { scope: "organization", audit: false },
  (ctx) => new DrizzlePropertyRepository(ctx.tx, ctx.orgId).listTemplates(),
);

export const listGroups = withPermission<[], Array<{ id: string; name: string; kind: string }>>(
  "group:read",
  { scope: "organization", audit: false },
  (ctx) => new DrizzlePropertyRepository(ctx.tx, ctx.orgId).listGroups(),
);

async function createInTx(ctx: ActorCtx, input: PropertyInput) {
  const c = await container();
  const repo = new DrizzlePropertyRepository(ctx.tx, ctx.orgId);
  const r = await createProperty(
    {
      repo,
      clock: c.clock,
      orgId: ctx.orgId,
      webhookCredentials: async () => ({
        token: c.crypto.randomToken(24),
        secretSealed: await c.crypto.seal(c.crypto.randomToken(32)),
      }),
    },
    input,
  );
  if (!r.ok) throw new HttpProblem(422, r.error.code, r.error.message);
  await repo.saveProvisioning(r.value.property.id, {
    step: "group",
    refs: {},
    attempts: 0,
    lastError: null,
  });
  return r.value;
}

export interface CreateState {
  error?: string;
  createdId?: string;
}

/** The wizard field a schema path points at, by its label: "Check these fields: Currency, Time zone." */
const FIELD_LABELS: Record<string, string> = {
  title: "wizard.title",
  kind: "wizard.kind",
  currency: "wizard.currency",
  timezone: "wizard.timezone",
  address: "wizard.street",
  roomTypes: "wizard.roomTypes",
  ratePlans: "wizard.ratePlans",
  groupIds: "wizard.groups",
  templateId: "wizard.template",
};

async function errorsT(ctx: ActorCtx) {
  return getTranslations({ locale: ctx.locale, namespace: "properties" });
}

async function invalidFields(ctx: ActorCtx, issues: ReadonlyArray<{ path: PropertyKey[] }>) {
  const t = await errorsT(ctx);
  const fields = [
    ...new Set(
      issues.map((i) => {
        const key = FIELD_LABELS[String(i.path[0] ?? "")];
        return key ? t(key) : t("errors.otherField");
      }),
    ),
  ];
  return t("errors.checkFields", { fields: fields.join(", ") });
}

/** Wizard submit (spec 03 §3.2, MODEL-1): a template pre-fills, the form overrides. */
export const createPropertyAction = withPermission<[CreateState, FormData], CreateState>(
  "property:create",
  {
    scope: "organization",
    subject: () => ({ kind: "property", id: "new" }),
    auditInput: (_p, fd) => ({ title: fd.get("title"), kind: fd.get("kind") }),
  },
  async (ctx, _prev, fd) => {
    const parsed = propertyInputSchema.safeParse({
      title: fd.get("title"),
      kind: fd.get("kind"),
      currency: fd.get("currency"),
      timezone: fd.get("timezone"),
      address: Object.fromEntries(
        (["street", "postcode", "city", "country"] as const)
          .map((k) => [k, String(fd.get(k) ?? "").trim()])
          .filter(([, v]) => v !== ""),
      ),
      groupIds: fd.getAll("groupIds").map(String).filter(Boolean),
      roomTypes: JSON.parse(String(fd.get("roomTypes") || "[]")) as unknown,
      ratePlans: JSON.parse(String(fd.get("ratePlans") || "[]")) as unknown,
      templateId: String(fd.get("templateId") ?? "") || undefined,
    });
    if (!parsed.success) return { error: await invalidFields(ctx, parsed.error.issues) };
    const { templateId, ...rest } = parsed.data;
    const sleeps = Number(fd.get("sleeps") ?? "");
    const form: PropertyInput = {
      ...rest,
      groupIds: rest.groupIds as IdT[] | undefined,
      ...(Number.isInteger(sleeps) && sleeps > 0 ? { sleeps } : {}),
    };
    let input: PropertyInput = form;
    if (templateId) {
      const t = await new DrizzlePropertyRepository(ctx.tx, ctx.orgId).getTemplate(templateId);
      if (!t) return { error: (await errorsT(ctx))("errors.templateGone") };
      input = fromTemplate(t, {
        ...form,
        ...(form.ratePlans?.length ? {} : { ratePlans: t.payload.ratePlans }),
        ...(form.roomTypes?.length ? {} : { roomTypes: t.payload.roomTypes }),
      } as PropertyInput);
    }
    const rooms = input.kind === "single_unit" ? [] : (input.roomTypes ?? []);
    const name = repeatedName(rooms.map((r) => r.title));
    if (name) return { error: (await errorsT(ctx))("errors.sameRoom", { name }) };
    const created = await createInTx(ctx, input);
    revalidatePath("/properties");
    return { createdId: created.property.id };
  },
);

export interface ImportState {
  error?: string;
  created?: number;
  errors?: string[];
  /** "Created 20 properties; 2 rows skipped", in the host's language. */
  message?: string;
}

/** Bulk CSV import (spec 03 §3.2): title,kind,currency,timezone,city,country,base_rate,min_stay per row. */
export const importCsvAction = withPermission<[ImportState, FormData], ImportState>(
  "property:bulk_import",
  {
    scope: "organization",
    subject: () => ({ kind: "property", id: "import" }),
    auditInput: (_p, fd) => ({ bytes: String(fd.get("csv") ?? "").length }),
  },
  async (ctx, _prev, fd) => {
    const csv = String(fd.get("csv") ?? "").trim();
    const templateId = String(fd.get("templateId") ?? "");
    const [org] = await rawRows<{ default_currency: string }>(
      ctx.tx,
      sql`select default_currency from organization where id = ${ctx.orgId}`,
    );
    const lines = csv.split(/\r?\n/).filter((l) => l.trim());
    const header = (lines.shift() ?? "").split(",").map((h) => h.trim().toLowerCase());
    if (!header.includes("title")) return { error: (await errorsT(ctx))("errors.csvHeader") };
    const template = templateId
      ? await new DrizzlePropertyRepository(ctx.tx, ctx.orgId).getTemplate(templateId)
      : null;
    const errors: string[] = [];
    let created = 0;
    for (const [i, line] of lines.entries()) {
      const cells = line.split(",").map((c) => c.trim());
      const row = Object.fromEntries(header.map((h, j) => [h, cells[j] ?? ""]));
      const parsed = fromCsvRow(row, {
        currency: org?.default_currency ?? "EUR",
        timezone: String(fd.get("timezone") || "UTC"),
      });
      if (!parsed.ok) {
        errors.push(
          (await errorsT(ctx))("errors.csvRow", { row: i + 2, message: parsed.error.message }),
        );
        continue;
      }
      const input = template
        ? fromTemplate(template, { ...parsed.value, ratePlans: parsed.value.ratePlans })
        : parsed.value;
      await createInTx(ctx, input);
      created++;
    }
    revalidatePath("/properties");
    const message = (await errorsT(ctx))("csv.done", { created, skipped: errors.length });
    return { created, errors, message };
  },
);

export const saveTemplateAction = withPermission<[FormData], void>(
  "template:manage",
  {
    scope: "organization",
    subject: (fd) => ({ kind: "property_template", id: String(fd.get("templateName")) }),
  },
  async (ctx, fd) => {
    const payload = propertyInputSchema
      .omit({ title: true, address: true, groupIds: true, templateId: true })
      .safeParse({
        kind: fd.get("kind"),
        currency: fd.get("currency"),
        timezone: fd.get("timezone"),
        roomTypes: JSON.parse(String(fd.get("roomTypes") || "[]")) as unknown,
        ratePlans: JSON.parse(String(fd.get("ratePlans") || "[]")) as unknown,
      });
    if (!payload.success)
      throw new HttpProblem(
        422,
        "invalid_template",
        payload.error.issues.map((i) => i.message).join("; "),
      );
    await new DrizzlePropertyRepository(ctx.tx, ctx.orgId).insertTemplate({
      id: Id.next(),
      name: String(fd.get("templateName") || "Template"),
      payload: payload.data,
      createdBy: ctx.userId,
    });
    revalidatePath("/properties");
  },
);

/** Clone: the source property's shape, new title (spec 03 §3.2). */
export const clonePropertyAction = withPermission<[FormData], { createdId: string }>(
  "property:clone",
  {
    scope: "organization",
    subject: (fd) => ({ kind: "property", id: String(fd.get("sourceId")) }),
  },
  async (ctx, fd) => {
    const repo = new DrizzlePropertyRepository(ctx.tx, ctx.orgId);
    const src = await repo.get(String(fd.get("sourceId")));
    if (!src) throw new HttpProblem(404, "not_found", "Property not found");
    const base = src.ratePlans.filter((r) => !r.parentRatePlanId);
    const created = await createInTx(ctx, {
      title: String(fd.get("title")),
      kind: src.property.kind,
      currency: src.property.currency,
      timezone: src.property.timezone,
      address: src.property.address,
      roomTypes: src.roomTypes.map((r) => ({
        title: r.title,
        countOfRooms: r.countOfRooms,
        occAdults: r.occAdults,
        occChildren: r.occChildren,
      })),
      ratePlans: base.map((r) => ({
        title: r.title,
        roomTypeTitle: src.roomTypes.find((t) => t.id === r.roomTypeId)?.title ?? "",
        baseRateMinor: 10000,
      })),
    });
    revalidatePath("/properties");
    return { createdId: created.property.id };
  },
);

/** Q7: adopt an existing Channex property. Provider ids are recorded; provisioning resumes at the webhook step. */
export const adoptPropertyAction = withPermission<[CreateState, FormData], CreateState>(
  "property:create",
  {
    scope: "organization",
    subject: (_p, fd) => ({
      kind: "property",
      id: `channex:${String(fd.get("channexPropertyId"))}`,
    }),
  },
  async (ctx, _prev, fd) => {
    const c = await container();
    const remoteId = String(fd.get("channexPropertyId") ?? "").trim();
    if (!remoteId) return { error: (await errorsT(ctx))("errors.adoptId") };
    const repo = new DrizzlePropertyRepository(ctx.tx, ctx.orgId);
    // the provider account may hold other customers' properties: an id that is in use is not theirs
    if (await repo.remoteLinkedElsewhere(remoteId, null))
      return { error: (await errorsT(ctx))("errors.adoptTaken") };
    const imp = await c.provider.importProperty(
      { id: remoteId },
      { dedupeKey: `adopt:${remoteId}`, requestId: ctx.requestId },
    );
    const kind =
      imp.roomTypes.length === 1 && imp.roomTypes[0]!.countOfRooms === 1
        ? "single_unit"
        : "multi_unit";
    const created = await createInTx(ctx, {
      title: imp.property.title,
      kind,
      currency: imp.property.currency,
      timezone: imp.property.timezone,
      ...(kind === "multi_unit"
        ? {
            roomTypes: imp.roomTypes.map((r) => ({
              title: r.title,
              countOfRooms: r.countOfRooms,
              occAdults: r.occAdults,
              occChildren: r.occChildren,
            })),
          }
        : {}),
      ratePlans: imp.ratePlans
        .filter((r) => !r.parentRatePlanId)
        .map((r) => {
          const roomTypeTitle = imp.roomTypes.find((t) => t.id === r.roomTypeId)?.title ?? "";
          return {
            title: localRatePlanTitle(r.title, roomTypeTitle),
            roomTypeTitle,
            baseRateMinor: 10000,
          };
        }),
    });
    const rtMap = created.roomTypes.map((rt, i) => ({
      local: rt.id,
      remote: imp.roomTypes[kind === "single_unit" ? 0 : i]!.id,
    }));
    const rpMap = created.ratePlans.map((rp) => ({
      local: rp.id,
      remote: imp.ratePlans.find((r) => r.title === rp.title && !r.parentRatePlanId)!.id,
    }));
    const taken = (await errorsT(ctx))("errors.adoptTaken");
    await repo
      .setRemoteIds({
        propertyId: { local: created.property.id, remote: remoteId },
        roomTypes: rtMap,
        ratePlans: rpMap,
      })
      .catch((e: unknown) => {
        // linked by somebody else since we asked: nothing of this import is kept
        throw e instanceof RemotePropertyTaken ? new HttpProblem(409, "already_linked", taken) : e;
      });
    await repo.movedHere(created.property.id, c.clock.now().epochMilliseconds);
    await repo.saveProvisioning(created.property.id, {
      step: "webhook",
      attempts: 0,
      lastError: null,
      refs: {
        property: remoteId,
        ...Object.fromEntries(rtMap.map((r) => [`rt:${r.local}`, r.remote])),
        ...Object.fromEntries(rpMap.map((r) => [`rp:${r.local}`, r.remote])),
      },
    });
    revalidatePath("/properties");
    return { createdId: created.property.id };
  },
);

/** Room types and rate plans across the portfolio, with today's rate (the inventory tabs). */
export const loadInventory = withPermission<[], PortfolioInventory>(
  "property:read",
  { scope: "organization", audit: false },
  async (ctx) => {
    const c = await container();
    return new DrizzlePropertyRepository(ctx.tx, ctx.orgId).inventory(
      c.clock.today("UTC").toString(),
    );
  },
);

export const loadAmenities = withPermission<
  [],
  Array<{ id: string; title: string; amenities: string[] }>
>("property:read", { scope: "organization", audit: false }, (ctx) =>
  new DrizzlePropertyRepository(ctx.tx, ctx.orgId).amenities(),
);

/**
 * What a property offers (spec 03 §3.2a): a known amenity by its key, anything else in the host's
 * own words. Known ones are kept under their English name, which every reader finds again.
 */
export const saveAmenitiesAction = withPermission<
  [{ propertyId: string; amenities: string[] }],
  void
>(
  "property:update",
  {
    scope: "property",
    resolveScope: (i) => ({ kind: "property", id: i.propertyId }),
    subject: (i) => ({ kind: "property", id: i.propertyId }),
    schema: z.object({ propertyId: z.uuid(), amenities: z.array(z.string().max(80)).max(200) }),
  },
  async (ctx, { propertyId, amenities }) => {
    const named = await getTranslations({ locale: "en", namespace: "amenities" });
    const known = new Set<string>(AMENITIES);
    await new DrizzlePropertyRepository(ctx.tx, ctx.orgId).setContent(propertyId, {
      amenities: normaliseAmenities(amenities.map((a) => (known.has(a) ? named(a) : a))),
    });
    revalidatePath("/properties/amenities");
    revalidatePath(`/properties/${propertyId}`);
  },
);
