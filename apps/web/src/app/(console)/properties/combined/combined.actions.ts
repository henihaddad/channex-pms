"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import type { CombineResult } from "@pms/jobs";
import {
  combinedListings,
  combineFor,
  combineForm,
  type CombinedListings,
  type CombineForm,
  type CombineInput,
} from "@/server/combined";
import { guestsOf } from "@/server/moves";
import { goTo, withPermission, type ActorCtx } from "@/server/with-permission";
import { combineWords, type CombineWords } from "./words";

/** Listings that are the same rooms (spec 06 §6.2a, personas: property manager, owner-operator). */

export const loadCombined = withPermission<[], CombinedListings>(
  "property:read",
  { scope: "organization", audit: false },
  (ctx) => combinedListings(ctx),
);

export const loadCombineForm = withPermission<[], CombineForm>(
  "property:read",
  { scope: "organization", audit: false },
  (ctx) => combineForm(ctx),
);

/** The result in sentences, with the names of guests who share a bed. */
async function inWords(ctx: ActorCtx, r: CombineResult, i: CombineInput): Promise<CombineWords> {
  const [t, tr] = await Promise.all([
    getTranslations({ locale: ctx.locale, namespace: "properties.combined" }),
    getTranslations({ locale: ctx.locale, namespace: "reservations.move.clash" }),
  ]);
  const { places } = await combineForm(ctx);
  const stays = r.ok ? r.clashes.flatMap((c) => c.stays) : [];
  const guests = await guestsOf(
    ctx,
    stays.map((s) => s.bookingId),
  );
  return combineWords(
    r,
    i,
    new Map(places.map((p) => [p.id, p])),
    new Map([
      ...[...guests].map(([id, g]): [string, string] => [id, g.short]),
      // the guest of a linked site has no name here (spec 06 §6.7a)
      ...stays.flatMap((s): Array<[string, string]> =>
        s.link ? [[s.entryId, tr("guestOf", { site: s.link.name })]] : [],
      ),
    ]),
    t,
    ctx.locale,
  );
}

/** What combining these would change: counted for real, written nowhere. */
export const previewCombineAction = withPermission<
  [{ propertyId: string } & CombineInput],
  CombineWords
>(
  "room_type:update",
  {
    scope: "property",
    resolveScope: (i) => ({ kind: "property", id: i.propertyId }),
    audit: false,
  },
  async (ctx, i) => inWords(ctx, await combineFor(ctx, i, { dryRun: true }), i),
);

export interface CombineState {
  error?: string;
}

/** `part` once per listing, and `units.<id>` for those that exist more than once. */
const asked = (fd: FormData): CombineInput => ({
  wholeId: String(fd.get("wholeId") ?? ""),
  parts: fd.getAll("part").map((id) => ({
    partId: String(id),
    units: Math.max(1, Math.trunc(Number(fd.get(`units.${String(id)}`) ?? 1)) || 1),
  })),
});

export const combineAction = withPermission<[CombineState, FormData], CombineState>(
  "room_type:update",
  {
    scope: "property",
    resolveScope: (_p, fd) => ({ kind: "property", id: String(fd.get("propertyId")) }),
    subject: (_p, fd) => ({ kind: "room_type", id: String(fd.get("wholeId")) }),
    auditInput: (_p, fd) => asked(fd),
  },
  async (ctx, _prev, fd) => {
    const i = asked(fd);
    if (i.parts.length === 0 && fd.get("apart") !== "yes") {
      const t = await getTranslations({ locale: ctx.locale, namespace: "properties.combined" });
      return { error: t("problem.none") };
    }
    const r = await combineFor(ctx, i, { dryRun: false });
    if (!r.ok) return { error: (await inWords(ctx, r, i)).problem ?? "" };
    for (const path of ["/properties", "/calendar", "/"]) revalidatePath(path, "layout");
    return goTo("/properties/combined");
  },
);
