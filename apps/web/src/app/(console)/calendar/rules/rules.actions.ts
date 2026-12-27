"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { Id, SMART_PRICING_MODES } from "@pms/core";
import { parsePrice } from "@/components/calendar-price";
import type { PreviewPlan } from "@/lib/smart-pricing";
import { undoOperation } from "@/server/ari";
import { priceRuleProblems, priceRuleSchema } from "@/server/price-rule-input";
import {
  keepPrices,
  nightsOf,
  previewOf,
  removeRule,
  runNow,
  saveRule,
  setHoldHours,
  setPriceLimits,
  setPricingMode,
  setRuleEnabled,
  type RunNow,
} from "@/server/smart-pricing";
import { goTo, withPermission, type ActorCtx } from "@/server/with-permission";

const HOME = "/calendar/rules";
const str = (fd: FormData, k: string): string => String(fd.get(k) ?? "").trim();
const propertyScope = {
  scope: "property" as const,
  resolveScope: (fd: FormData) => ({ kind: "property" as const, id: str(fd, "propertyId") }),
};
const listingPage = (fd: FormData) => `${HOME}/listing/${str(fd, "propertyId")}`;
/** The page the button was on: a listing's own, or the overview. */
const backPage = (fd: FormData) => (fd.get("back") === "listing" ? listingPage(fd) : HOME);
const mode = z.enum(SMART_PRICING_MODES);

/** Back to a page of this section, with what the click did in the address so the page can say it. */
function done(path: string, r: RunNow) {
  revalidatePath("/calendar", "layout");
  const q = Object.entries(r).map(([k, v]) => `${k}=${String(v)}`);
  return goTo(`${path}?done=1&${q.join("&")}`);
}

/** The typed limits as minor units, or the first plan whose two fields do not make sense. */
function readLimits(fd: FormData) {
  const currency = str(fd, "currency") || "EUR";
  const out = [];
  for (const ratePlanId of fd.getAll("plan").map(String)) {
    const typed = [str(fd, `floor.${ratePlanId}`), str(fd, `ceiling.${ratePlanId}`)];
    const [floorMinor, ceilingMinor] = typed.map((x) =>
      x === "" ? null : parsePrice(x, currency),
    );
    const problem = (kind: "number" | "order") => ({ problem: { ratePlanId, kind } });
    if (typed.some((x) => x !== "" && !parsePrice(x, currency))) return problem("number");
    if (floorMinor != null && ceilingMinor != null && floorMinor > ceilingMinor)
      return problem("order");
    out.push({ ratePlanId, floorMinor: floorMinor ?? null, ceilingMinor: ceilingMinor ?? null });
  }
  return out;
}

export interface SaveState {
  problems: string[];
}
/** Create or change a rule, then run the rules at once where they are on (YR-1). */
async function save(ctx: ActorCtx, id: string | null, fd: FormData) {
  const rule = priceRuleSchema.safeParse(JSON.parse(str(fd, "rule") || "{}"));
  if (!rule.success) return { problems: ["nothing"] };
  const problems = priceRuleProblems(rule.data);
  if (problems.length > 0) return { problems };
  return done(HOME, await saveRule(ctx, { id: id ?? Id.next(), ...rule.data }, id === null));
}
const saveOptions = {
  scope: "organization" as const,
  auditInput: (_state: SaveState, fd: FormData) => ({ id: str(fd, "id"), rule: str(fd, "rule") }),
};

export const createRuleAction = withPermission<[SaveState, FormData], SaveState>(
  "yield_rule:create",
  saveOptions,
  async (ctx, _state, fd) => save(ctx, null, fd),
);

export const updateRuleAction = withPermission<[SaveState, FormData], SaveState>(
  "yield_rule:update",
  saveOptions,
  async (ctx, _state, fd) => save(ctx, str(fd, "id"), fd),
);

export const toggleRuleAction = withPermission<[FormData], void>(
  "yield_rule:update",
  { scope: "organization" },
  async (ctx, fd) => done(HOME, await setRuleEnabled(ctx, str(fd, "id"), fd.get("on") === "1")),
);

export const deleteRuleAction = withPermission<[FormData], void>(
  "yield_rule:delete",
  { scope: "organization" },
  async (ctx, fd) => done(HOME, await removeRule(ctx, str(fd, "id"))),
);

/** Off, suggest or automatic, for one listing. */
export const setModeAction = withPermission<[FormData], void>(
  "yield_rule:execute",
  propertyScope,
  async (ctx, fd) => {
    const restore = fd.get("restore") !== "0";
    const to = mode.parse(fd.get("mode"));
    return done(backPage(fd), await setPricingMode(ctx, [str(fd, "propertyId")], to, restore));
  },
);

/** The same for every listing: the kill switch, and letting the rules run everywhere (YR-6). */
export const setAllModesAction = withPermission<[FormData], void>(
  "yield_rule:execute",
  { scope: "organization" },
  async (ctx, fd) => {
    const restore = fd.get("restore") !== "0";
    return done(HOME, await setPricingMode(ctx, null, mode.parse(fd.get("mode")), restore));
  },
);

/** A person agrees with what the rules suggest on a listing (YR-4). */
export const applyRulesAction = withPermission<[FormData], void>(
  "yield_rule:execute",
  propertyScope,
  async (ctx, fd) => done(listingPage(fd), await runNow(ctx, [str(fd, "propertyId")], true)),
);

const nightRange = z
  .object({ ratePlanId: z.uuid(), from: z.iso.date(), to: z.iso.date() })
  // no calendar is longer than this, and nobody waits for a range somebody made up
  .refine((r) => r.from <= r.to && Date.parse(r.to) - Date.parse(r.from) < 800 * 86_400_000);
/** "Keep this price" on a range of nights, or hand them back to the rules (YR-5). */
export const keepNightsAction = withPermission<[FormData], void>(
  "ari:update_rate",
  propertyScope,
  async (ctx, fd) => {
    const [ratePlanId, from, to] = str(fd, "nights").split("|");
    const range = nightRange.parse({ ratePlanId, from, to });
    const keep = fd.get("keep") !== "0";
    const nights = nightsOf(range);
    return done(listingPage(fd), await keepPrices(ctx, str(fd, "propertyId"), nights, keep));
  },
);

export interface LimitsState {
  problem: { ratePlanId: string; kind: "number" | "order" } | null;
}
/** Lowest and highest price per rate plan (YR-2). */
export const setLimitsAction = withPermission<[LimitsState, FormData], LimitsState>(
  "yield_rule:update",
  {
    scope: "property",
    resolveScope: (_state, fd) => propertyScope.resolveScope(fd),
    auditInput: (_state, fd) => fd,
  },
  async (ctx, _state, fd) => {
    const limits = readLimits(fd);
    if ("problem" in limits) return limits;
    return done(listingPage(fd), await setPriceLimits(ctx, str(fd, "propertyId"), limits));
  },
);

export const setHoldAction = withPermission<[FormData], void>(
  "yield_rule:update",
  { scope: "organization" },
  async (ctx, fd) => {
    const hours = str(fd, "hours");
    const parsed = hours === "" ? null : z.coerce.number().int().min(0).max(8760).parse(hours);
    return done(HOME, await setHoldHours(ctx, parsed));
  },
);

/** Every night of a run back as it was; the rules then only suggest on that listing. */
export const undoRunAction = withPermission<[FormData], void>(
  "yield_rule:execute",
  propertyScope,
  async (ctx, fd) => {
    await undoOperation(ctx, str(fd, "operationId"), str(fd, "propertyId"));
    revalidatePath("/calendar", "layout");
    return goTo(`${backPage(fd)}?undone=1`);
  },
);

/** Another listing's nights for the editor's preview. */
export const previewListingAction = withPermission<[{ propertyId: string }], PreviewPlan | null>(
  "yield_rule:read",
  {
    scope: "property",
    resolveScope: (i) => ({ kind: "property", id: i.propertyId }),
    schema: z.object({ propertyId: z.uuid() }),
    audit: false,
  },
  async (ctx, { propertyId }) => previewOf(ctx, propertyId),
);
