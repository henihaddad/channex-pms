"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { BOOKING_RULE_LIMITS as MAX } from "@pms/core";
import type {
  RulesAnswer,
  RulesChange,
  RulesEffect,
  RulesOverview,
} from "@/components/rules/types";
import { rulesOverview, saveRules, tryRules } from "@/server/booking-rules";
import { withPermission } from "@/server/with-permission";

/** Booking rules (spec 06 §6.4), for the owner-operator and the property_manager (spec 02). */
const upTo = (min: number, max: number) => z.number().int().min(min).max(max);
const change = z.object({
  propertyId: z.string().uuid(),
  rules: z.object({
    noticeDays: upTo(0, MAX.noticeDays),
    noticeUntil: upTo(1, 23).nullable(),
    windowMonths: upTo(1, MAX.windowMonths).nullable(),
    gapNights: upTo(0, MAX.gapNights),
    keepRooms: upTo(0, MAX.keepRooms),
    releaseDays: upTo(0, MAX.releaseDays).nullable(),
  }),
});

export const loadRulesAction = withPermission<[], RulesOverview>(
  "yield_rule:read",
  { scope: "organization", audit: false },
  async (ctx) => rulesOverview(ctx),
);

/** The coming weeks under these rules, and what they close and open; nothing is written. */
export const tryRulesAction = withPermission<[RulesChange], RulesEffect>(
  "yield_rule:read",
  { scope: "organization", schema: change, audit: false },
  async (ctx, i) => tryRules(ctx, i),
);

export const saveRulesAction = withPermission<[RulesChange[]], RulesAnswer>(
  "yield_rule:update",
  { scope: "organization", schema: z.array(change).min(1).max(500) },
  async (ctx, changes) => {
    const answer = await saveRules(ctx, changes);
    revalidatePath("/calendar/rules");
    return answer;
  },
);
