import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { channelTitle, type FilingState } from "@pms/core";
import { notAsked, type NotAsked } from "@pms/jobs";
import { AUTHORITY_PAGES, dueText, type SayDesk } from "../../components/check-in-desk-text";
import { AUTHORITY_NAMES, stepLabel, type SayCheckIn } from "../../components/check-in-text";
import {
  asProblem,
  askGuest,
  checkInDeps,
  checkInPanel,
  deskUnits,
  letGuestIn,
  markReported,
  stayOf,
  unmarkReported,
  type DeskFiling,
  type DeskUnit,
  type MissingGuest,
} from "../check-in-desk";
import { HttpProblem } from "../errors";
import type { ActorCtx } from "../with-permission";
import { op } from "./op";

/**
 * Online check-in and the registration of guests for the host's assistant and scripts (spec 10
 * §10.6a, spec 04 §4.7a): who has checked in, what is missing, and which stays an authority has
 * to hear of by when. Names and questions only: no answer of a guest passes through here.
 */

const id = z.string().min(1).max(64);
const byProperty = (i: { propertyId: string }) => ({ kind: "property" as const, id: i.propertyId });
const theStay = {
  reservationId: id,
  propertyId: id.describe("Property id of the reservation"),
};
const aBooking = (i: { reservationId: string }) => ({ kind: "booking", id: i.reservationId });

interface Words {
  form: SayCheckIn;
  desk: SayDesk;
}
/** The console's words in English, the language an assistant is spoken to in here. */
async function words(): Promise<Words> {
  const [form, desk] = await Promise.all([
    getTranslations({ locale: "en", namespace: "checkIn" }),
    getTranslations({ locale: "en", namespace: "checkInDesk" }),
  ]);
  return { form: form as unknown as SayCheckIn, desk: desk as unknown as SayDesk };
}

const missing = (guests: readonly MissingGuest[]) =>
  guests.map((g) => ({ guest: g.name, answers: g.fields ?? "not begun yet" }));

const NOT_ASKED: Readonly<Record<NotAsked, string>> = {
  done: "The guest has already checked in online.",
  cancelled: "The booking was cancelled.",
  nothing: "The listing asks this guest for nothing.",
  channel: "Airbnb allows no form of the host's for this stay.",
  no_address: "The booking has no email address to write to.",
};

const STATE: Readonly<Record<FilingState, string>> = {
  late: "late",
  changed: "changed_since_sent",
  open: "ready_to_send",
  answers: "answers_missing",
  later: "not_arrived_yet",
  form: "to_print_and_sign",
  filed: "sent",
  nobody: "nobody_to_report",
};

const due = (f: Pick<DeskFiling, "due" | "timezone">, t: SayDesk) =>
  f.due === null ? {} : { dueAt: f.due, dueBy: dueText(f.due, f.timezone, t, "en") };

async function checkInState(ctx: ActorCtx, bookingId: string) {
  const [p, t] = await Promise.all([checkInPanel(ctx, bookingId), words()]);
  if (!p) throw new HttpProblem(404, "not_found", "No reservation that is still on");
  return {
    reservationId: p.bookingId,
    propertyId: p.propertyId,
    listing: p.propertyTitle,
    guest: p.guestName,
    channel: p.channel ? channelTitle(p.channel) : "direct",
    arrival: p.arrivalDate,
    departure: p.departureDate,
    done: p.done,
    completedAt: p.completedAt,
    asked: p.steps.map((s) => ({ what: stepLabel(s.step, t.form), done: s.done })),
    guestsComing: p.coming,
    arrivalTime: p.arrivalTime,
    ...(p.arrivalUnknown ? { arrivalTimeNotKnownYet: true } : {}),
    stillMissing: missing(p.missing),
    ...(p.leftOut.length > 0
      ? { notAskedBecauseOfAirbnb: p.leftOut.map((x) => t.desk(`card.leftOutWhat.${x}`)) }
      : {}),
    wayInWaits: p.held,
    letInByTheTeam: p.released,
    linkSentAt: p.linkSentAt,
    ...(p.askNot === null
      ? { canSendLink: true }
      : { canSendLink: false, because: NOT_ASKED[p.askNot] }),
    registration:
      p.filing && p.authority
        ? {
            authority: AUTHORITY_NAMES[p.authority],
            state: STATE[p.filing.state],
            guests: p.filing.people,
            ...due(p.filing, t.desk),
            sentAt: p.filing.sent?.at ?? null,
          }
        : null,
  };
}

export const getCheckIn = op({
  name: "get_check_in",
  title: "See how far a guest is with the online check-in",
  description:
    "The online check-in of one reservation: what the listing asks, what is done, whose answers are still missing and which ones (names and questions, never the answers), whether the door code and the messages that say how to get in wait for it, when the guest last got the link, and whether an authority has to hear of the guests and by when. Use it for 'has the family arriving tomorrow checked in?'.",
  permission: "booking:read",
  scope: "organization",
  write: false,
  audit: false,
  schema: z.object({ reservationId: id }),
  rest: { method: "GET", path: "/api/v1/reservations/{id}/check-in", idKey: "reservationId" },
  run: (ctx, i) => checkInState(ctx, i.reservationId),
});

export const sendCheckInLink = op({
  name: "send_check_in_link",
  title: "Send a guest the link to the online check-in",
  description:
    "Write to the guest with their own link to the online check-in, in the language they speak: an invitation the first time, a reminder afterwards. The answer holds the text that went out. Refused when the check-in is done, the listing asks for nothing or the channel allows no form (get_check_in says so beforehand).",
  permission: "message:send",
  scope: "property",
  write: true,
  destructive: true,
  resolveScope: byProperty,
  subject: aBooking,
  schema: z.object(theStay),
  rest: {
    method: "POST",
    path: "/api/v1/reservations/{id}/check-in/link",
    idKey: "reservationId",
    status: 201,
  },
  run: async (ctx, i) => {
    const stay = await stayOf(ctx, { propertyId: i.propertyId, bookingId: i.reservationId });
    const why = notAsked(stay);
    if (why) throw new HttpProblem(409, "not_asked", NOT_ASKED[why]);
    return asProblem(() => askGuest(ctx, i.reservationId));
  },
});

export const letGuestInOp = op({
  name: "let_guest_in",
  title: "Give out the door code without the check-in",
  description:
    "For a listing where the door code waits for the online check-in: let this guest have the way in at the usual time although answers are missing (yes=false makes it wait again). The questions stay open. Be sure the host decided: the guests may still have to be reported.",
  permission: "booking:modify",
  scope: "property",
  write: true,
  destructive: true,
  resolveScope: byProperty,
  subject: aBooking,
  schema: z.object({ ...theStay, yes: z.boolean().default(true) }),
  rest: {
    method: "POST",
    path: "/api/v1/reservations/{id}/check-in/let-in",
    idKey: "reservationId",
  },
  run: async (ctx, i) => {
    await letGuestIn(ctx, { propertyId: i.propertyId, bookingId: i.reservationId, yes: i.yes });
    return checkInState(ctx, i.reservationId);
  },
});

function registration(s: DeskFiling, t: SayDesk) {
  return {
    reservationId: s.bookingId,
    propertyId: s.propertyId,
    listing: s.propertyTitle,
    guest: s.guestName,
    arrival: s.arrivalDate,
    state: STATE[s.state],
    guests: s.people,
    ...due(s, t),
    inFile: s.inFile,
    ...(s.byHand ? { typeByHand: t("report.byHand") } : {}),
    stillMissing: missing(s.missing),
    linkSentAt: s.linkSentAt,
    sentAt: s.sent?.at ?? null,
    /** What mark_registration_sent takes back, so that a later change is noticed. */
    version: s.fingerprint,
  };
}

function unit(u: DeskUnit, appUrl: string, t: SayDesk) {
  const ready = u.stays.some((s) => s.inFile);
  return {
    authority: AUTHORITY_NAMES[u.authority],
    page: AUTHORITY_PAGES[u.authority] ?? null,
    listings: u.listings.map((l) => ({ propertyId: l.id, listing: l.title })),
    ...(u.key === null && u.authority !== "police_form"
      ? {
          numbersMissing: `The listings' numbers from ${AUTHORITY_NAMES[u.authority]} are not entered yet: ${appUrl}/reservations/check-in/settings?listing=${u.listings[0]?.id ?? ""}#numbers`,
        }
      : {}),
    fileNumber: ready ? u.number : null,
    file:
      ready && u.key !== null
        ? `${appUrl}/api/v1/registrations/file?unit=${encodeURIComponent(u.key)}`
        : null,
    stays: u.stays.map((s) => registration(s, t)),
  };
}

export const listRegistrations = op({
  name: "list_registrations",
  title: "List the guests an authority has to hear of",
  description:
    "Stays whose guests have to be reported (SIBA in Portugal, SES.HOSPEDAJES in Spain, Alloggiati Web in Italy) or sign a police form (France), grouped by the file they go into, the most urgent first: late, ready, or waiting for answers, each with its deadline where the listing is. OTAbridge makes the file and sends nothing: the host downloads it (file needs the permission booking:read_pii), uploads it on the authority's own page, and then mark_registration_sent keeps the record.",
  permission: "booking:read",
  scope: "organization",
  write: false,
  audit: false,
  schema: z.object({}),
  rest: { method: "GET", path: "/api/v1/registrations" },
  run: async (ctx) => {
    const [units, t, deps] = await Promise.all([deskUnits(ctx), words(), checkInDeps()]);
    const stays = units.flatMap((u) => u.stays);
    const count = (...states: FilingState[]) =>
      stays.filter((s) => states.includes(s.state)).length;
    return {
      late: count("late"),
      ready: count("open", "changed", "form"),
      waitingForAnswers: count("answers"),
      units: units.map((u) => unit(u, deps.appUrl ?? "", t.desk)),
    };
  },
});

export const markRegistrationSent = op({
  name: "mark_registration_sent",
  title: "Record that a stay was reported",
  description:
    "Record that the host has reported the guests of a stay to the authority, or has the signed forms. It reports nobody by itself: only use it when the host says that the file was uploaded. Pass the version (and fileNumber) list_registrations gave, so that a guest who changed something in the meantime brings the stay back to the list. sent=false takes it back.",
  permission: "booking:modify",
  scope: "property",
  write: true,
  resolveScope: byProperty,
  subject: aBooking,
  schema: z.object({
    ...theStay,
    sent: z.boolean().default(true),
    version: z.string().max(128).optional().describe("From list_registrations"),
    fileNumber: z.number().int().min(1).max(99_999).optional().describe("From list_registrations"),
  }),
  rest: {
    method: "POST",
    path: "/api/v1/reservations/{id}/registration",
    idKey: "reservationId",
  },
  run: async (ctx, i) => {
    const stay = { propertyId: i.propertyId, bookingId: i.reservationId };
    if (i.sent) {
      await stayOf(ctx, stay);
      await markReported(ctx, {
        stays: [{ bookingId: i.reservationId, ...(i.version ? { fingerprint: i.version } : {}) }],
        number: i.fileNumber ?? null,
      });
    } else await unmarkReported(ctx, stay);
    return (await checkInState(ctx, i.reservationId)).registration;
  },
});
