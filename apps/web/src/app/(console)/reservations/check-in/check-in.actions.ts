"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import type { CheckInSettings, Establishment, EstablishmentField } from "@pms/core";
import {
  askGuests,
  checkInDesk,
  checkInPanel,
  letGuestIn,
  markReported,
  unmarkReported,
  type CheckInDesk,
  type CheckInPanel,
} from "@/server/check-in-desk";
import {
  checkInMessages,
  checkInSetup,
  clearCheckIn,
  saveCheckIn,
  saveNumbers,
  setCheckInMessage,
  type CheckInMessages,
  type CheckInSetup,
} from "@/server/check-in-setup";
import { staySheets, type StaySheets } from "@/server/check-in-sheets";
import { HttpProblem } from "@/server/errors";
import { withPermission } from "@/server/with-permission";

const id = z.string().uuid();
interface OfStay {
  propertyId: string;
  bookingId: string;
}
const atProperty = {
  scope: "property" as const,
  resolveScope: (i: { propertyId: string }) => ({ kind: "property" as const, id: i.propertyId }),
};
const theBooking = (i: OfStay) => ({ kind: "booking", id: i.bookingId });
const ofStay = z.object({ propertyId: id, bookingId: id });

/** What the page shows: done, or which rule said no. */
export type Outcome<T = object> = ({ ok: true } & T) | { ok: false; code: string };
async function outcome<T extends object>(fn: () => Promise<T | void>): Promise<Outcome<T>> {
  try {
    const more = await fn();
    revalidatePath("/reservations", "layout");
    revalidatePath("/inbox", "layout");
    return { ok: true, ...more } as Outcome<T>;
  } catch (e) {
    if (e instanceof HttpProblem && e.status < 500) return { ok: false, code: e.code };
    throw e;
  }
}

// ---- the board -------------------------------------------------------------------------------

export interface CheckInBoard extends CheckInDesk {
  messages: CheckInMessages;
}

/** Who arrives, what is missing and what an authority has to hear of (spec 10 §10.6a). */
export const loadCheckInBoard = withPermission<[], CheckInBoard>(
  "booking:read",
  { scope: "organization", audit: false },
  async (ctx) => ({ ...(await checkInDesk(ctx)), messages: await checkInMessages(ctx) }),
);

const ask = z.object({ bookingIds: z.array(id).min(1).max(200) });
export const askGuestsAction = withPermission<[z.infer<typeof ask>], Outcome<{ asked: string[] }>>(
  "message:send",
  {
    scope: "organization",
    schema: ask,
    subject: (i) => ({
      kind: "booking",
      id: i.bookingIds.length === 1 ? i.bookingIds[0]! : "checkin-reminders",
    }),
  },
  (ctx, i) => outcome(async () => ({ asked: await askGuests(ctx, i.bookingIds) })),
);

const mark = z.object({
  stays: z
    .array(z.object({ bookingId: id, fingerprint: z.string().max(200) }))
    .min(1)
    .max(500),
  number: z.number().int().min(1).max(99_999).nullable(),
});
/** "I have uploaded it": from now on the stays count as reported, until something changes. */
export const markReportedAction = withPermission<[z.infer<typeof mark>], Outcome>(
  "booking:modify",
  {
    scope: "organization",
    schema: mark,
    subject: (i) => ({ kind: "registration", id: i.stays[0]!.bookingId }),
    auditInput: (i) => ({ stays: i.stays.map((s) => s.bookingId), number: i.number }),
  },
  (ctx, i) =>
    outcome(async () => {
      await markReported(ctx, i);
    }),
);

export const unmarkReportedAction = withPermission<[OfStay], Outcome>(
  "booking:modify",
  { ...atProperty, schema: ofStay, subject: theBooking },
  (ctx, i) => outcome(() => unmarkReported(ctx, i)),
);

// ---- one stay --------------------------------------------------------------------------------

export const loadCheckInPanel = withPermission<[OfStay], CheckInPanel | null>(
  "booking:read",
  { ...atProperty, audit: false },
  async (ctx, i) => {
    const panel = await checkInPanel(ctx, i.bookingId);
    return panel?.propertyId === i.propertyId ? panel : null;
  },
);

const letIn = ofStay.extend({ yes: z.boolean() });
export const letInAction = withPermission<[z.infer<typeof letIn>], Outcome>(
  "booking:modify",
  { ...atProperty, schema: letIn, subject: theBooking },
  (ctx, i) => outcome(() => letGuestIn(ctx, i)),
);

/** The answers themselves, for paper: guest data, so it is written down who looked. */
export const loadStaySheets = withPermission<[OfStay], StaySheets>(
  "booking:read_pii",
  { ...atProperty, schema: ofStay, subject: theBooking },
  (ctx, i) => staySheets(ctx, i),
);

// ---- the settings ----------------------------------------------------------------------------

export const loadCheckInSetup = withPermission<[{ listing: string | null }], CheckInSetup>(
  "property:read",
  { scope: "organization", audit: false },
  (ctx, i) => checkInSetup(ctx, i.listing),
);

/** What the listings ask of their guests before they arrive. */
export const saveCheckInAction = withPermission<[{ settings: CheckInSettings }], Outcome>(
  "property:update",
  { scope: "organization", subject: () => ({ kind: "check_in", id: "portfolio" }) },
  (ctx, i) => outcome(() => saveCheckIn(ctx, null, i.settings)),
);

/** One listing with its own settings; `null` follows the others again. */
export const saveListingCheckInAction = withPermission<
  [{ propertyId: string; settings: CheckInSettings | null }],
  Outcome
>("property:update", atProperty, (ctx, i) =>
  outcome(() =>
    i.settings === null
      ? clearCheckIn(ctx, i.propertyId)
      : saveCheckIn(ctx, i.propertyId, i.settings),
  ),
);

/** The numbers an authority gave the listing; the ones that cannot be right come back. */
export const saveNumbersAction = withPermission<
  [{ propertyId: string; numbers: Establishment }],
  Outcome<{ problems: readonly EstablishmentField[] }>
>("property:update", atProperty, (ctx, i) =>
  outcome(async () => ({ problems: await saveNumbers(ctx, i.propertyId, i.numbers) })),
);

const message = z.object({ which: z.enum(["invite", "remind"]), on: z.boolean() });
export const setCheckInMessageAction = withPermission<[z.infer<typeof message>], Outcome>(
  "automation:manage",
  {
    scope: "organization",
    schema: message,
    subject: (i) => ({ kind: "automation_rule", id: `check_in:${i.which}` }),
  },
  (ctx, i) =>
    outcome(async () => {
      const t = await getTranslations({ locale: ctx.locale, namespace: "checkInDesk.messages" });
      await setCheckInMessage(ctx, i.which, i.on, {
        template: t(`${i.which}.template`),
        rule: t(`${i.which}.rule`),
      });
    }),
);
