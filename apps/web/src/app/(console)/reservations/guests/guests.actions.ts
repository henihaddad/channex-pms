"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { DrizzleOperationsRepository, type BarredRow, type NoteRow } from "@pms/db";
import type { GuestAddress } from "@/lib/guest-address";
import { container } from "@/server/container";
import {
  alertAboutBarred,
  barGuest,
  copyFor,
  eraseGuest,
  erasure,
  guestContact,
  guestDoubles,
  guestList,
  guestsOf,
  guestView,
  noteAboutGuest,
  personNamed,
  personOnFile,
  searchGuests,
  welcomeGuest,
  type ErasureView,
  type GuestContactLines,
  type GuestCopyView,
  type GuestDoublesView,
  type GuestsView,
  type GuestView,
} from "@/server/guests";
import { goTo, withPermission, type ActorCtx } from "@/server/with-permission";
import type { Side } from "./same";
import { asSide } from "./words";

/**
 * The people who booked (spec 08 §8.12). Persona: `property_manager`, `reservations_agent`. What is
 * typed about a guest stays out of the activity log: that one is never erased, and a guest may ask
 * to be.
 */
const asked = { scope: "organization", audit: false } as const;

export const loadGuests = withPermission<[GuestAddress], GuestsView>(
  "booking:read",
  asked,
  guestList,
);
export const loadGuest = withPermission<[string], GuestView>("booking:read", asked, guestView);
export const loadDoubles = withPermission<[], GuestDoublesView>(
  "booking:read",
  asked,
  guestDoubles,
);
/** What would go and what would stay: read without the password, which only the erasing asks for. */
export const loadErasure = withPermission<[string], ErasureView>(
  "guest:erase",
  { ...asked, stepUp: false },
  erasure,
);

const opened = (kind: string) =>
  ({
    scope: "organization",
    subject: (id: string) => ({ kind, id }),
    auditInput: () => null,
  }) as const;
/** Everything on file about one guest, to be handed to them: the log says that it was made. */
export const loadGuestCopy = withPermission<[string, { notes: boolean }], GuestCopyView | null>(
  "booking:read_pii",
  opened("guest_copy"),
  copyFor,
);
/** How to reach them: opened for whoever may see it, and written down that they looked. */
export const guestContactAction = withPermission<[string], GuestContactLines>(
  "booking:read_pii",
  opened("guest"),
  async (ctx, id) => guestContact(ctx, await personNamed(ctx, id)),
);

/** Guests to choose from, by what somebody remembers of them. */
export const searchGuestsAction = withPermission<[string], Side[]>(
  "booking:modify",
  { ...asked, schema: z.string().max(200) },
  async (ctx, typed) => {
    const t = await getTranslations({ locale: ctx.locale, namespace: "guests" });
    const { today, rows } = await searchGuests(ctx, typed);
    return rows.map((g) => asSide(g, today, t, ctx.locale));
  },
);

const one = { guestId: z.uuid() };
/** What the log calls it: the kind picks its words, and the guest is the same (lib/activity.ts). */
const about = (kind = "guest") =>
  ({
    scope: "organization",
    subject: (i: { guestId: string }) => ({ kind, id: i.guestId }),
  }) as const;
const nowOf = async () => (await container()).clock.now().toString();
const shown = () => revalidatePath("/reservations", "layout");

/**
 * What stood there travels to the page and back sealed, for its undo: so it returns by whoever said
 * it and from when they did, and nobody can write something in another's name.
 */
const sealed = async (stood: unknown): Promise<string> =>
  (await container()).crypto.seal(JSON.stringify(stood));
const unsealed = async <X>(kept: string): Promise<X> =>
  JSON.parse(await (await container()).crypto.open(kept)) as X;

const two = z.object({ one: z.uuid(), other: z.uuid() });
type Two = z.infer<typeof two>;
const aboutTwo = {
  scope: "organization",
  schema: two,
  subject: (i: Two) => ({ kind: "guest_same", id: i.one }),
} as const;

const both = async (ctx: ActorCtx, i: Two): Promise<[string, string]> => [
  await personOnFile(ctx, i.one),
  await personOnFile(ctx, i.other),
];
/** Whoever is somebody else from now on may be a person who is not wanted back, or no longer be. */
async function settled(ctx: ActorCtx): Promise<void> {
  await alertAboutBarred(ctx);
  shown();
}

/** One person: all that was the second one's stands with the first. Returns which it was, for the undo. */
export const joinGuestsAction = withPermission<[Two], string[]>(
  "booking:modify",
  aboutTwo,
  async (ctx, i) => {
    const [stays, goes] = await both(ctx, i);
    if (stays === goes) return [];
    const guests = await guestsOf(ctx);
    const rows = (await guests.rowsOfPerson(goes)).map((g) => g.id);
    await guests.join(stays, goes);
    await settled(ctx);
    return rows;
  },
);

const some = z.object({ ...one, rows: z.array(z.uuid()).max(500) });
export const undoJoinAction = withPermission<[z.infer<typeof some>], void>(
  "booking:modify",
  { ...about("guest_same"), schema: some },
  async (ctx, i) => {
    await (await guestsOf(ctx)).undoJoin(await personNamed(ctx, i.guestId), i.rows);
    await settled(ctx);
  },
);

/** Two people: nobody is asked about them again. */
export const keepApartAction = withPermission<[Two], void>(
  "booking:modify",
  aboutTwo,
  async (ctx, i) => {
    await (await guestsOf(ctx)).keepApart(...(await both(ctx, i)), ctx.userId, await nowOf());
    await settled(ctx);
  },
);
export const askAgainAction = withPermission<[Two], void>(
  "booking:modify",
  aboutTwo,
  async (ctx, i) => {
    await (await guestsOf(ctx)).askAgain(...(await both(ctx, i)));
    await settled(ctx);
  },
);

/** Some of the stays were somebody else's: they leave with a page of their own. */
export const separateGuestAction = withPermission<[z.infer<typeof some>], void>(
  "booking:modify",
  { ...about("guest_same"), schema: some },
  async (ctx, i) => {
    const guests = await guestsOf(ctx);
    const person = await personOnFile(ctx, i.guestId);
    const all = (await guests.rowsOfPerson(person)).map((g) => g.id);
    const theirs = await guests.separate(person, i.rows, ctx.userId, await nowOf());
    // the row that stood for all of them may be the one that left
    const here = await personNamed(ctx, all.find((id) => !i.rows.includes(id)) ?? person);
    await settled(ctx);
    return goTo(`/reservations/guests/${here}${theirs ? `?parted=${theirs}` : ""}`);
  },
);

const reason = z.object({ ...one, why: z.string().trim().min(1).max(1000) });
/** Not to be hosted again, and why; said again it changes the reason (GST-5). Returns what stood. */
export const barGuestAction = withPermission<[z.infer<typeof reason>], string>(
  "booking:modify",
  { ...about("guest_welcome"), schema: reason, redact: ["why"] },
  async (ctx, i) => {
    const before = await barGuest(ctx, i.guestId, i.why);
    shown();
    return sealed(before);
  },
);
const guest = z.object(one);
type Guest = z.infer<typeof guest>;
export const welcomeGuestAction = withPermission<[Guest], string>(
  "booking:modify",
  { ...about("guest_welcome"), schema: guest },
  async (ctx, i) => {
    const before = await welcomeGuest(ctx, i.guestId);
    shown();
    return sealed(before);
  },
);
const kept = z.object({ ...one, kept: z.string().max(100_000) });
type Kept = z.infer<typeof kept>;
/** The undo of both: exactly what was said before, and nothing where nothing was. */
export const putBarBackAction = withPermission<[Kept], void>(
  "booking:modify",
  { ...about("guest_welcome"), schema: kept, redact: ["kept"] },
  async (ctx, i) => {
    const person = await personOnFile(ctx, i.guestId);
    await (await guestsOf(ctx)).barAgain(person, await unsealed<BarredRow[]>(i.kept));
    await settled(ctx);
  },
);

const news = z.object({
  ...one,
  /** Since when they want none: from now on, since a day in the past, or not at all. */
  refused: z.union([z.literal("now"), z.iso.datetime()]).nullable(),
});
/**
 * Whether they want no news from us. Returns since when that stood before, which the undo says
 * again: a guest who asked in May has asked in May.
 */
export const guestNewsAction = withPermission<[z.infer<typeof news>], string | null>(
  "booking:modify",
  { ...about("guest_news"), schema: news },
  async (ctx, i) => {
    const person = await personOnFile(ctx, i.guestId);
    const guests = await guestsOf(ctx);
    const { refusedOn } = await guests.news(person);
    await guests.wantNoNews(person, i.refused === "now" ? await nowOf() : i.refused);
    shown();
    return refusedOn;
  },
);

const words = z.object({ ...one, body: z.string().trim().min(1).max(2000) });
export const addGuestNoteAction = withPermission<[z.infer<typeof words>], void>(
  "note:create",
  { ...about(), schema: words, redact: ["body"] },
  async (ctx, i) => {
    await noteAboutGuest(ctx, i.guestId, i.body);
    shown();
  },
);
const note = z.object({ ...one, noteId: z.uuid() });
/** A note stands with whom it was written about, whoever they were joined to since. */
export const removeGuestNoteAction = withPermission<[z.infer<typeof note>], string>(
  "note:create",
  { ...about("guest_note"), schema: note },
  async (ctx, i) => {
    const notes = new DrizzleOperationsRepository(ctx.tx, ctx.orgId);
    const gone = await notes.removeNote("guest", i.guestId, i.noteId);
    shown();
    return gone ? sealed(gone) : "";
  },
);
export const putGuestNoteBackAction = withPermission<[Kept], void>(
  "note:create",
  { ...about(), schema: kept, redact: ["kept"] },
  async (ctx, i) => {
    await personOnFile(ctx, i.guestId);
    const gone = i.kept ? await unsealed<NoteRow>(i.kept) : null;
    if (gone?.subjectType === "guest" && gone.subjectId === i.guestId)
      await new DrizzleOperationsRepository(ctx.tx, ctx.orgId).putNoteBack(gone);
    shown();
  },
);

/**
 * Forgotten for good (GST-6): the server asks for the password, and refuses, with nothing done, as
 * long as the data is needed.
 */
export const eraseGuestAction = withPermission<[Guest], { password?: true; needed?: true }>(
  "guest:erase",
  { ...about(), schema: guest, passwordNeeded: { password: true } },
  async (ctx, i) => {
    const gone = await eraseGuest(ctx, i.guestId);
    if (!gone) return { needed: true };
    shown();
    return goTo(`/reservations/guests?erased=${gone.bookings}`);
  },
);
