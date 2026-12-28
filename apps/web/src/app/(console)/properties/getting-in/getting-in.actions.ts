"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { OPENS, SETTERS, WAYS } from "@pms/core";
import type { CodeHolder, CodeMark } from "@pms/db";
import {
  anotherCode,
  codeHolders,
  codeIsNotOn,
  codeIsOff,
  codeIsOn,
  gettingInPage,
  guestCode,
  placeCode,
  saveWays,
  type GettingInPage,
  type WaysChange,
} from "@/server/getting-in";
import { withPermission } from "@/server/with-permission";

/**
 * How guests get in (spec 08 §8.4a), and what the doors know. Whoever looks at a code is on the
 * record; the codes themselves never are.
 */
const uuid = z.uuid();
const atPlace = {
  scope: "property" as const,
  resolveScope: (i: { propertyId: string }) => ({ kind: "property" as const, id: i.propertyId }),
};
const place = (i: { propertyId: string }) => ({ kind: "way_in", id: i.propertyId });
const guestsCode = (i: { codeId: string }) => ({ kind: "access_credential", id: i.codeId });
const door = (i: { codeId: string }) => ({ kind: "door", id: i.codeId });

const show = (bookingId: string): void => {
  for (const path of ["/", "/properties/getting-in", `/reservations/${bookingId}`])
    revalidatePath(path);
};

export const loadGettingIn = withPermission<[], GettingInPage>(
  "access_credential:read",
  { scope: "organization", audit: false },
  (ctx) => gettingInPage(ctx),
);

const said = z.object({
  way: z.enum(WAYS),
  opens: z.enum(OPENS),
  code: z.string().max(40).nullable(),
  digits: z.int().min(1).max(20),
  setter: z.enum(SETTERS),
  notes: z.record(z.string().max(8), z.string().max(2_000)),
  mainLocale: z.string().max(8),
  staffNote: z.string().max(1_000).nullable(),
});
export const saveWaysAction = withPermission<[WaysChange[]], void>(
  "access_credential:issue",
  {
    scope: "organization",
    schema: z
      .array(
        z.object({
          propertyId: uuid,
          own: said.nullable(),
          rooms: z.array(said.extend({ unitId: uuid })).max(500),
        }),
      )
      .min(1)
      .max(500),
    subject: (changes) => place(changes[0]!),
    auditInput: (changes) =>
      changes.map((c) => ({
        propertyId: c.propertyId,
        way: c.own?.way ?? null,
        rooms: c.rooms.length,
        newCode: c.own?.code != null || c.rooms.some((r) => r.code !== null),
      })),
  },
  async (ctx, changes) => {
    await saveWays(ctx, changes);
    for (const path of ["/", "/properties/getting-in"]) revalidatePath(path);
  },
);

export const codeHoldersAction = withPermission<[{ propertyId: string }], CodeHolder[]>(
  "access_credential:issue",
  { ...atPlace, schema: z.object({ propertyId: uuid }), audit: false },
  (ctx, i) => codeHolders(ctx, i.propertyId),
);

export const placeCodeAction = withPermission<[{ propertyId: string; wayId: string }], string>(
  "access_credential:read",
  { ...atPlace, schema: z.object({ propertyId: uuid, wayId: uuid }), subject: place },
  (ctx, i) => placeCode(ctx, i),
);

const atDoor = z.object({ propertyId: uuid, codeId: uuid });
export const guestCodeAction = withPermission<[{ propertyId: string; codeId: string }], string>(
  "access_credential:read",
  { ...atPlace, schema: atDoor, subject: guestsCode },
  (ctx, i) => guestCode(ctx, i),
);

/** "It is on the door"; answers what the undo needs, or null when the code is gone. */
export const codeIsOnAction = withPermission<
  [{ propertyId: string; codeId: string }],
  CodeMark | null
>("access_credential:issue", { ...atPlace, schema: atDoor, subject: door }, async (ctx, i) => {
  const { bookingId, was } = await codeIsOn(ctx, i);
  show(bookingId);
  return was;
});

const at = z.iso.datetime().nullable();
export const codeIsNotOnAction = withPermission<[{ propertyId: string; was: CodeMark }], void>(
  "access_credential:issue",
  {
    ...atPlace,
    schema: z.object({
      propertyId: uuid,
      was: z.object({ id: uuid, setAt: at, setFrom: at, setTo: at }),
    }),
    subject: (i) => door({ codeId: i.was.id }),
  },
  async (ctx, i) => {
    show(await codeIsNotOn(ctx, i));
  },
);

export const codeIsOffAction = withPermission<
  [{ propertyId: string; codeId: string; off: boolean }],
  void
>(
  "access_credential:revoke",
  { ...atPlace, schema: atDoor.extend({ off: z.boolean() }), subject: door },
  async (ctx, i) => {
    show(await codeIsOff(ctx, i));
  },
);

/** Another code for one guest: typed for them, or (`own` null) what everybody there gets. */
export const anotherCodeAction = withPermission<
  [
    {
      propertyId: string;
      bookingId: string;
      unitId: string | null;
      own: { code: string; opens: (typeof OPENS)[number]; set: boolean } | null;
    },
  ],
  boolean
>(
  "access_credential:issue",
  {
    ...atPlace,
    schema: z.object({
      propertyId: uuid,
      bookingId: uuid,
      unitId: uuid.nullable(),
      own: z
        .object({ code: z.string().max(40), opens: z.enum(OPENS), set: z.boolean() })
        .nullable(),
    }),
    subject: (i) => ({ kind: "booking", id: i.bookingId }),
    auditInput: ({ own, ...i }) => ({ ...i, typed: own !== null }),
  },
  async (ctx, i) => {
    const done = await anotherCode(ctx, i);
    show(i.bookingId);
    return done;
  },
);
