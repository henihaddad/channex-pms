"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { DrizzleOperationsRepository } from "@pms/db";
import type { GuestAddress } from "@/lib/guest-address";
import { container } from "@/server/container";
import { textOf } from "@/server/fields";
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
/** What would go and what would stay: read without the password, which only the erasing itself asks for. */
export const loadErasure = withPermission<[string], ErasureView>(
  "guest:erase",
  { ...asked, stepUp: false },
  erasure,
);

/** Everything on file about one guest, to be handed to them: written down like every look at it. */
export const loadGuestCopy = withPermission<[string, { notes: boolean }], GuestCopyView | null>(
  "booking:read_pii",
  { scope: "organization", subject: (id) => ({ kind: "guest", id }), auditInput: () => null },
  copyFor,
);

/** Guests to choose from, by what somebody remembers of them. */
export const searchGuestsAction = withPermission<[string], Side[]>(
  "booking:modify",
  asked,
  async (ctx, typed) => {
    const t = await words(ctx, "guests");
    const { today, rows } = await searchGuests(ctx, typed);
    return rows.map((g) => asSide(g, today, t, ctx.locale));
  },
);

/** How to reach them: opened for whoever may see it, and written down that they looked. */
export const guestContactAction = withPermission<[string], GuestContactLines>(
  "booking:read_pii",
  { scope: "organization", subject: (id) => ({ kind: "guest", id }), auditInput: () => null },
  async (ctx, id) => guestContact(ctx, await personNamed(ctx, id)),
);

const idOf = (fd: FormData, name = "guestId") => textOf(fd, name);
const aboutGuest = {
  scope: "organization",
  subject: (fd: FormData) => ({ kind: "guest", id: idOf(fd) }),
  redact: ["why", "body"],
} as const;
/** The same for an action that answers in place, whose form comes second. */
const answered = {
  ...aboutGuest,
  subject: (_prev: unknown, fd: FormData) => aboutGuest.subject(fd),
  auditInput: (_prev: unknown, fd: FormData) => fd,
} as const;

const words = (ctx: ActorCtx, namespace: string) =>
  getTranslations({ locale: ctx.locale, namespace });
const nowOf = async () => (await container()).clock.now().toString();
const shown = () => revalidatePath("/reservations", "layout");

/** What somebody says about whether two guests are one person, and how to take it back. */
export type Say = "same" | "different" | "undoSame" | "undoDifferent";
export interface SaidOfTwo {
  ok?: string;
  error?: string;
  undo?: { say: Say; one: string; other: string; rows: string[] };
}

export const sayWhoAction = withPermission<[SaidOfTwo, FormData], SaidOfTwo>(
  "booking:modify",
  { ...answered, subject: (_prev, fd) => ({ kind: "guest", id: idOf(fd, "one") }) },
  async (ctx, _prev, fd) => {
    const t = await words(ctx, "guests.same");
    const guests = await guestsOf(ctx);
    const say = String(fd.get("say")) as Say;
    const one = await guests.personOf(idOf(fd, "one"));
    const other = await guests.personOf(idOf(fd, "other"));
    if (!one || !other) return { error: t("gone") };
    const answer = await SAYING[say]?.({ ctx, one, other, rows: fd.getAll("row").map(String) });
    if (!answer) return { error: t("gone") };
    await alertAboutBarred(ctx);
    shown();
    return answer(t);
  },
);

interface Two {
  ctx: ActorCtx;
  one: string;
  other: string;
  rows: string[];
}
type Words = Awaited<ReturnType<typeof words>>;

/** Each of the four, and the words it is answered with. */
const SAYING: Partial<Record<Say, (i: Two) => Promise<(t: Words) => SaidOfTwo>>> = {
  same: async ({ ctx, one, other }) => {
    const guests = await guestsOf(ctx);
    const theirs = await guests.rowsOfPerson(other);
    const rows = theirs.map((g) => g.id);
    const last = theirs.at(-1);
    await guests.join(one, other);
    const name = `${last?.name ?? ""} ${last?.surname ?? ""}`.trim();
    return (t) => ({ ok: t("joined", { name }), undo: { say: "undoSame", one, other, rows } });
  },
  different: async ({ ctx, one, other }) => {
    await (await guestsOf(ctx)).keepApart(one, other, ctx.userId, await nowOf());
    return (t) => ({ ok: t("apart"), undo: { say: "undoDifferent", one, other, rows: [] } });
  },
  undoSame: async ({ ctx, one, rows }) => {
    await (await guestsOf(ctx)).undoJoin(one, rows);
    return (t) => ({ ok: t("undone") });
  },
  undoDifferent: async ({ ctx, one, other }) => {
    await (await guestsOf(ctx)).askAgain(one, other);
    return (t) => ({ ok: t("undone") });
  },
};

/** Some of the stays were somebody else's: they leave with a page of their own. */
export const splitGuestAction = withPermission<[{ error?: string }, FormData], { error?: string }>(
  "booking:modify",
  answered,
  async (ctx, _prev, fd) => {
    const guests = await guestsOf(ctx);
    const person = await personNamed(ctx, idOf(fd));
    const all = (await guests.rowsOfPerson(person)).map((g) => g.id);
    const rows = fd.getAll("row").map(String);
    const theirs = await guests.separate(person, rows, ctx.userId, await nowOf());
    const stays = all.find((id) => !rows.includes(id));
    if (!theirs || !stays) return { error: (await words(ctx, "guests.split"))("chooseSome") };
    await alertAboutBarred(ctx);
    shown();
    return goTo(`/reservations/guests/${await personNamed(ctx, stays)}?parted=${theirs}`);
  },
);

/** Not to be hosted again, and why; said again it changes the reason (GST-5). */
export const barGuestAction = withPermission<
  [{ ok?: string; error?: string }, FormData],
  { ok?: string; error?: string }
>("booking:modify", answered, async (ctx, _prev, fd) => {
  const t = await words(ctx, "guests.bar");
  const why = textOf(fd, "why");
  if (!why) return { error: t("whyMissing") };
  await barGuest(ctx, idOf(fd), why);
  shown();
  return { ok: t("saved") };
});

export const welcomeGuestAction = withPermission<[FormData], void>(
  "booking:modify",
  aboutGuest,
  async (ctx, fd) => {
    await welcomeGuest(ctx, idOf(fd));
    shown();
  },
);

/** They want no news any more; or that was a mistake. */
export const guestNewsAction = withPermission<[FormData], void>(
  "booking:modify",
  aboutGuest,
  async (ctx, fd) => {
    const stop = fd.get("news") === "stop";
    const person = await personNamed(ctx, idOf(fd));
    await (await guestsOf(ctx)).wantNoNews(person, stop ? await nowOf() : null);
    shown();
  },
);

export const addGuestNoteAction = withPermission<[FormData], void>(
  "note:create",
  aboutGuest,
  async (ctx, fd) => {
    const body = textOf(fd, "body");
    if (body) await noteAboutGuest(ctx, idOf(fd), body);
    shown();
  },
);

/** The note stands on the row of the guest it was written about, whoever they were joined to since. */
export const removeGuestNoteAction = withPermission<[FormData], void>(
  "note:create",
  aboutGuest,
  async (ctx, fd) => {
    await new DrizzleOperationsRepository(ctx.tx, ctx.orgId).removeNote(
      "guest",
      idOf(fd),
      idOf(fd, "noteId"),
    );
    shown();
  },
);

/** Forgotten for good (GST-6): the server asks for the password, and refuses while they are needed. */
export const eraseGuestAction = withPermission<[{ error?: string }, FormData], { error?: string }>(
  "guest:erase",
  { ...answered, stepUp: true },
  async (ctx, _prev, fd) => {
    const gone = await eraseGuest(ctx, idOf(fd));
    if (!gone) return { error: (await words(ctx, "guests.erase"))("neededNow") };
    shown();
    return goTo(`/reservations/guests?erased=${gone.bookings}`);
  },
);
