"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { DrizzleOperationsRepository, saveArrivalHour, type NoteRow } from "@pms/db";
import { hour } from "@/server/agent/op";
import { assertInProperty } from "@/server/booking-scope";
import { container } from "@/server/container";
import { withPermission, type ActorCtx } from "@/server/with-permission";

/**
 * What anybody who works with bookings may write down on one, whoever may change it: a guest tells
 * whoever answers the phone when they come (spec 05 BK-12), and what the cleaners have to know
 * (spec 08 OPS-19). The words stay out of the activity log, which is never erased.
 */
const stay = { propertyId: z.uuid(), bookingId: z.uuid() };
type Stay = { propertyId: string; bookingId: string };
const at = {
  scope: "property" as const,
  resolveScope: (i: Stay) => ({ kind: "property" as const, id: i.propertyId }),
};
const about = (kind: string) => (i: Stay) => ({ kind, id: i.bookingId });

/** The notes of one booking, once it is where the request says it is. */
async function notesOf(ctx: ActorCtx, i: Stay): Promise<DrizzleOperationsRepository> {
  await assertInProperty(ctx, i.bookingId, i.propertyId);
  revalidatePath(`/reservations/${i.bookingId}`);
  return new DrizzleOperationsRepository(ctx.tx, ctx.orgId);
}

const newNote = z.object({
  ...stay,
  body: z.string().trim().min(1).max(2000),
  pinned: z.boolean().optional(),
  /** The cleaners read it as well. */
  cleaners: z.boolean().optional(),
});
/** Returns which note it is, for its undo. */
export const addNoteAction = withPermission<[z.infer<typeof newNote>], string>(
  "note:create",
  { ...at, schema: newNote, subject: about("booking"), redact: ["body"] },
  async (ctx, i) =>
    (await notesOf(ctx, i)).addNote({
      subjectType: "booking",
      subjectId: i.bookingId,
      body: i.body,
      authorId: ctx.userId,
      pinned: i.pinned ?? false,
      readers: i.cleaners ? "cleaners" : "staff",
    }),
);

const oneNote = z.object({ ...stay, noteId: z.uuid() });
/**
 * Gone at once. What it was travels back sealed, for the undo: so it returns by whoever wrote it and
 * from when they did, and nobody can write one in another's name.
 */
export const removeNoteAction = withPermission<[z.infer<typeof oneNote>], string>(
  "note:create",
  { ...at, schema: oneNote, subject: about("booking_note") },
  async (ctx, i) => {
    const gone = await (await notesOf(ctx, i)).removeNote("booking", i.bookingId, i.noteId);
    return gone ? (await container()).crypto.seal(JSON.stringify(gone)) : "";
  },
);

const keptNote = z.object({ ...stay, kept: z.string().max(20_000) });
export const putNoteBackAction = withPermission<[z.infer<typeof keptNote>], void>(
  "note:create",
  { ...at, schema: keptNote, subject: about("booking"), redact: ["kept"] },
  async (ctx, i) => {
    const notes = await notesOf(ctx, i);
    if (!i.kept) return;
    const note = JSON.parse(await (await container()).crypto.open(i.kept)) as NoteRow;
    if (note.subjectId === i.bookingId) await notes.putNoteBack(note);
  },
);

const arrival = z.object({ ...stay, hour: hour.nullable() });
/** When the guest is expected, or null when nobody knows any more. Returns what was known before. */
export const setArrivalHourAction = withPermission<[z.infer<typeof arrival>], string | null>(
  "note:create",
  { ...at, schema: arrival, subject: about("arrival_hour") },
  async (ctx, i) => {
    await assertInProperty(ctx, i.bookingId, i.propertyId);
    // it stands beside the conversation too, where a reply notes it
    revalidatePath("/inbox");
    revalidatePath(`/reservations/${i.bookingId}`);
    return saveArrivalHour(ctx.tx, i.bookingId, i.hour);
  },
);
