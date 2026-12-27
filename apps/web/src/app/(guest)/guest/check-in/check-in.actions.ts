"use server";

import { headers } from "next/headers";
import {
  CheckInError,
  removePerson,
  saveArrival,
  saveNames,
  saveParty,
  savePerson,
  signRules,
  type StayCheckIn,
} from "@pms/jobs";
import { personFromForm } from "@/components/check-in-form";
import { afterwards, here } from "@/server/check-in";
import { engineDeps } from "@/server/booking-engine";
import { withGuestSession, type GuestCtx } from "@/server/guest-session";
import { clientIp } from "@/server/session";

const str = (fd: FormData, k: string): string => String(fd.get(k) ?? "").trim();
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/**
 * Saves a part of the check-in and goes on to what is still missing. A rule that says no (the
 * booking was cancelled, the answers are gone) is something the page tells, not a failure.
 */
async function step(ctx: GuestCtx, fd: FormData, save: () => Promise<string>): Promise<void> {
  try {
    const next = await save();
    ctx.goTo(fd.has("later") ? "/guest" : next);
  } catch (e) {
    if (!(e instanceof CheckInError)) throw e;
    ctx.goTo(here({ step: str(fd, "step") || null, problem: e.code }));
  }
}

/** The hour they come (spec 10 §10.6a), or that they do not know it yet. */
export const saveArrivalAction = withGuestSession<[FormData], void>(async (ctx, fd) => {
  const unknown = fd.has("unknown");
  const time = /^([01]\d|2[0-3]):[0-5]\d/.exec(str(fd, "arrivalTime"))?.[0] ?? null;
  await step(ctx, fd, async () => {
    if (!unknown && time === null) return here({ step: "arrival", check: true });
    const c = await saveArrival(await engineDeps(), ctx.tx, ctx.orgId, ctx.bookingId, {
      time: unknown ? null : time,
      preferences: str(fd, "preferences").slice(0, 2000) || null,
    });
    return afterwards(c, "arrival");
  });
});

/** Everyone's name, where the listing asks for nothing else. */
export const saveNamesAction = withGuestSession<[FormData], void>(async (ctx, fd) => {
  const [ids, first, last] = ["id", "firstName", "surname"].map((k) => fd.getAll(k).map(String));
  const names = ids!.map((id, i) => ({
    id,
    firstName: first![i] ?? null,
    surname: last![i] ?? null,
  }));
  await step(ctx, fd, async () => {
    if (names.some((n) => !UUID.test(n.id))) throw new CheckInError("not_found", "No such guest");
    const deps = await engineDeps();
    await saveNames(deps, ctx.tx, ctx.orgId, ctx.bookingId, names);
    const c = await saveParty(deps, ctx.tx, ctx.orgId, ctx.bookingId, { coming: names.length });
    return afterwards(c, "guests", true);
  });
});

/** How many come, and in Italy whether they are a family or a group. */
export const savePartyAction = withGuestSession<[FormData], void>(async (ctx, fd) => {
  const coming = Number(str(fd, "coming"));
  const party = str(fd, "party");
  await step(ctx, fd, async () => {
    await saveParty(await engineDeps(), ctx.tx, ctx.orgId, ctx.bookingId, {
      ...(Number.isInteger(coming) && coming > 0 ? { coming } : {}),
      ...(party === "family" || party === "group" ? { party } : {}),
    });
    return here({ step: "guests", list: true });
  });
});

/** One guest, complete or not: what they typed is kept, and what is missing is asked again. */
export const savePersonAction = withGuestSession<[FormData], void>(async (ctx, fd) => {
  const id = str(fd, "id");
  await step(ctx, fd, async () => {
    if (!UUID.test(id)) throw new CheckInError("not_found", "No such guest");
    const { checkIn, person } = await savePerson(
      await engineDeps(),
      ctx.tx,
      ctx.orgId,
      ctx.bookingId,
      personFromForm(id, fd),
    );
    if (person.problems.length > 0) return here({ step: "guests", guest: id, check: true });
    return nextGuest(checkIn, id);
  });
});

/** Whoever is not complete comes next, first the ones after this guest. */
function nextGuest(c: StayCheckIn, id: string): string {
  const { people, coming } = c.view;
  const at = people.findIndex((p) => p.person.id === id);
  const left = [...people.slice(at + 1), ...people.slice(0, at)].find((p) => p.problems.length > 0);
  if (left) return here({ step: "guests", guest: left.person.id });
  if (people.length < coming) return here({ step: "guests", guest: "new" });
  return afterwards(c, "guests");
}

/** Somebody who does not come after all. */
export const removePersonAction = withGuestSession<[FormData], void>(async (ctx, fd) => {
  const id = str(fd, "id");
  await step(ctx, fd, async () => {
    await removePerson(
      await engineDeps(),
      ctx.tx,
      ctx.orgId,
      ctx.bookingId,
      UUID.test(id) ? id : null,
    );
    return here({ step: "guests", list: true });
  });
});

/** The rules, agreed to with a name and, where they could draw one, a signature. */
export const signRulesAction = withGuestSession<[FormData], void>(async (ctx, fd) => {
  const [ip, agent] = await Promise.all([clientIp(), headers()]);
  await step(ctx, fd, async () => {
    if (!fd.has("agree")) throw new CheckInError("not_signed", "The box has not been ticked");
    const c = await signRules(await engineDeps(), ctx.tx, ctx.orgId, ctx.bookingId, {
      language: str(fd, "language") || ctx.locale,
      signer: str(fd, "signer"),
      signature: str(fd, "signature") || null,
      hash: str(fd, "hash"),
      ip: ip ?? null,
      userAgent: agent.get("user-agent")?.slice(0, 400) ?? null,
    });
    return afterwards(c, "rules");
  });
});
