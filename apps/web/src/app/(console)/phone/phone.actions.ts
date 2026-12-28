"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { quietHours, type PushOutcome } from "@pms/core";
import type { BrowserSubscription } from "@/lib/phone-browser";
import {
  forgetMine,
  keepOn,
  mine,
  phonePage,
  savePhone,
  subscriptionShape,
  switchOff,
  switchOnMine,
  tryMine,
  type PhonePage,
  type SwitchedOn,
} from "@/server/phone";
import { withPermission } from "@/server/with-permission";

const read = { scope: "organization" as const, audit: false };
const own = { scope: "organization" as const, subject: () => ({ kind: "phone", id: "own" }) };

export const loadPhone = withPermission<[], PhonePage>("report:read", read, phonePage);

/** This browser rings from now on; its address and keys stay out of the audit log. */
export const switchOnAction = withPermission<[BrowserSubscription, string], SwitchedOn>(
  "report:read",
  { ...own, auditInput: () => ({ on: true }) },
  async (ctx, raw, zone) => {
    const done = await switchOnMine(
      ctx,
      subscriptionShape.parse(raw),
      z.string().max(64).parse(zone),
    );
    revalidatePath("/phone");
    return done;
  },
);

/** Every time the app opens: a browser changes its address now and then, and nobody would know. */
export const keepPhoneAction = withPermission<[BrowserSubscription], boolean>(
  "report:read",
  read,
  (ctx, raw) => keepOn(ctx.tx, ctx.orgId, mine(ctx), subscriptionShape.parse(raw)),
);

export const switchOffAction = withPermission<[string], void>(
  "report:read",
  { ...own, auditInput: () => ({ on: false }) },
  async (ctx, endpoint) => {
    await switchOff(ctx.tx, ctx.orgId, ctx.userId, z.string().max(2_000).parse(endpoint));
    revalidatePath("/phone");
  },
);

export const tryPhoneAction = withPermission<[string], PushOutcome | null>(
  "report:read",
  own,
  (ctx, deviceId) => tryMine(ctx, z.string().uuid().parse(deviceId)),
);

export const forgetPhoneAction = withPermission<[FormData], void>(
  "report:read",
  { ...own, auditInput: (fd) => ({ device: fd.get("device") }) },
  async (ctx, fd) => {
    await forgetMine(ctx, z.string().uuid().parse(fd.get("device")));
    revalidatePath("/phone");
  },
);

const hour = z.string().regex(/^\d\d:\d\d$/);

/** What it rings for, and when not. */
export const savePhoneAction = withPermission<
  [{ saved: number } | null, FormData],
  { saved: number } | null
>(
  "report:read",
  { ...own, auditInput: (_, fd) => ({ kinds: [...fd.keys()].join(" ") }) },
  async (ctx, before, fd) => {
    const on = (name: string) => fd.get(name) === "on";
    await savePhone(ctx, {
      bookings: on("bookings"),
      changes: on("changes"),
      messages: on("messages"),
      notices: on("notices"),
      names: on("names"),
      quiet: on("quiet") ? quietHours(hour.parse(fd.get("from")), hour.parse(fd.get("to"))) : null,
      timezone: z.string().min(1).max(64).parse(fd.get("timezone")),
    });
    revalidatePath("/phone");
    return { saved: (before?.saved ?? 0) + 1 };
  },
);
