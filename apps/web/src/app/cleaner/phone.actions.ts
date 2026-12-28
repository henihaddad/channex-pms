"use server";

import { z } from "zod";
import type { BrowserSubscription } from "@/lib/phone-browser";
import {
  keepOn,
  mine,
  subscriptionShape,
  switchOff,
  switchOnMine,
  type SwitchedOn,
} from "@/server/phone";
import { withPermission } from "@/server/with-permission";

/** The phone of somebody who cleans and signs in (spec 09 §9.13; persona: the cleaner). */
const mineOnly = { scope: "organization" as const, narrows: ["own"] as const };
const own = { ...mineOnly, subject: () => ({ kind: "phone", id: "own" }) };

export const myPhoneOnAction = withPermission<[BrowserSubscription, string], SwitchedOn>(
  "turnover:read_own",
  { ...own, auditInput: () => ({ on: true }) },
  (ctx, raw, zone) =>
    switchOnMine(ctx, subscriptionShape.parse(raw), z.string().max(64).parse(zone)),
);

export const keepMyPhoneAction = withPermission<[BrowserSubscription], boolean>(
  "turnover:read_own",
  { ...mineOnly, audit: false },
  (ctx, raw) => keepOn(ctx.tx, ctx.orgId, mine(ctx), subscriptionShape.parse(raw)),
);

export const myPhoneOffAction = withPermission<[string], void>(
  "turnover:read_own",
  { ...own, auditInput: () => ({ on: false }) },
  (ctx, endpoint) =>
    switchOff(ctx.tx, ctx.orgId, ctx.userId, z.string().max(2_000).parse(endpoint)),
);
