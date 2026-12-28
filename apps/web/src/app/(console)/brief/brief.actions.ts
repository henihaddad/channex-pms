"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  briefPage,
  cleansForNobody,
  saveBrief,
  sendBriefNow,
  type BriefPage,
} from "@/server/brief";
import { withPermission } from "@/server/with-permission";

const read = { scope: "organization" as const, audit: false };
const own = {
  scope: "organization" as const,
  subject: () => ({ kind: "morning_brief", id: "own" }),
};

export const loadBrief = withPermission<[], BriefPage>("report:read", read, briefPage);

export const loadCleansForNobody = withPermission("turnover:read", read, cleansForNobody);

/** When it comes, or not at all. Refused only without a day to come on. */
export const saveBriefAction = withPermission<
  [{ problem: "days" } | null, FormData],
  { problem: "days" } | null
>(
  "report:read",
  { ...own, auditInput: (_, fd) => ({ on: fd.get("on"), hour: fd.get("hour") }) },
  async (ctx, _, fd) => {
    const weekdays = z.array(z.coerce.number().int().min(1).max(7)).parse(fd.getAll("weekday"));
    const enabled = fd.get("on") === "yes";
    if (enabled && weekdays.length === 0) return { problem: "days" };
    const hour = z.coerce.number().int().parse(fd.get("hour"));
    const timezone = z.string().min(1).max(64).parse(fd.get("timezone"));
    await saveBrief(ctx, { enabled, hour, weekdays: [...new Set(weekdays)], timezone });
    revalidatePath("/brief");
    ctx.goTo(`/brief?done=${enabled ? "on" : "off"}`);
    return null;
  },
);

export const sendBriefNowAction = withPermission<[], { to: string } | null>(
  "report:read",
  own,
  sendBriefNow,
);
