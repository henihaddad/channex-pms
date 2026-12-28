import { dayIn, dayNumber } from "../shared/local-date.js";
import { onChannel, type LeftOut } from "./channel.js";
import { authorityOf } from "./countries.js";
import { filingState, filingWindow, type FilingState, type FilingWindow } from "./filing.js";
import { checkPeople, emptyPerson, headOf, homeOf } from "./people.js";
import type { CheckInSettings } from "./settings.js";
import { checkInProgress, codeHeld, type CheckInProgress } from "./steps.js";
import type {
  Authority,
  Party,
  PersonField,
  PersonState,
  RegistrationStay,
  StayPerson,
} from "./types.js";
import { byCharacter } from "../shared/text.js";

/** What the booking itself says about somebody who comes, to fill the form in with. */
export type KnownGuest = Partial<
  Pick<StayPerson, "firstName" | "surname" | "residenceCountry" | "phone" | "email">
>;

/** A stay with everything its guests have answered so far. */
export interface CheckInStay {
  bookingId: string;
  /** Where it was booked, by the channel's own name; `null` for a direct booking. */
  channel: string | null;
  /** ISO alpha-2 of the listing, `null` when its address does not say. */
  country: string | null;
  timezone: string;
  arrivalDate: string;
  departureDate: string;
  /** Property-local `HH:MM`, the agreed one where one was agreed. */
  checkInTime: string;
  /** How many the booking is for, babies included. */
  booked: number;
  /** Whoever booked first, then anybody else the channel or an older form named. */
  known: readonly KnownGuest[];
  /** What an older form wrote down: names, which are an answer where nothing else is asked. */
  older: readonly KnownGuest[];
  arrivalTime: string | null;
  arrivalUnknown: boolean;
  /** How many come, once the guest has said so. */
  coming: number | null;
  party: Party | null;
  people: readonly StayPerson[];
  /** The answers were there, and have been deleted as the law wants (`keptUntil`). */
  forgotten: boolean;
  /** Somebody of the team let them in without the rest. */
  released: boolean;
  /** The last signature under the rules, and the dates it was given for. */
  agreement: { arrivalDate: string; departureDate: string } | null;
  filed: { fingerprint: string } | null;
}

export interface CheckInView {
  /** Who hears of this stay: by the listing's country, and only where the host switched it on. */
  authority: Authority | null;
  /** The host wants what the law asks for, and nothing says which country's. */
  countryMissing: boolean;
  stay: RegistrationStay;
  coming: number;
  people: readonly PersonState[];
  progress: CheckInProgress;
  /** What the host asks for and this guest is not asked, because of where they booked. */
  leftOut: readonly LeftOut[];
  /** Whether the guest may be sent a link to the form. */
  mayLink: boolean;
  forgotten: boolean;
  /** Signed, but for other dates than the stay has now. */
  signedBefore: boolean;
  /** The door code and the way in wait for the check-in. */
  held: boolean;
  filing: {
    state: FilingState;
    window: FilingWindow | null;
    /** Every guest has answered everything. */
    complete: boolean;
    /** How many people the authority hears of. */
    people: number;
    fingerprint: string;
  } | null;
}

/** A channel's own forwarding address: it stops working after the stay and belongs to nobody. */
const RELAY =
  /@(?:guest|m|messages|reply|relay)\.(?:airbnb|booking|expediapartnercentral|homeaway|vrbo)\.[a-z.]+$/i;
export const ownEmail = (email: string | null): string | null =>
  email !== null && !RELAY.test(email) ? email : null;

/** Somebody the booking knows, as the start of their form. */
export const personFrom = (id: string, known: KnownGuest | undefined): StayPerson => ({
  ...emptyPerson(id),
  ...known,
});

/** What of a person goes into a file, as one text to take a fingerprint of. */
function told(state: PersonState, head: StayPerson, stay: RegistrationStay): unknown {
  const p = state.person;
  const home = homeOf(p, head);
  const value = (f: PersonField): unknown => (f in home ? home[f as keyof typeof home] : p[f]);
  // Spain wants everybody's address, also of those who were not asked because it is the same
  const fields = new Set<PersonField>([
    ...state.asked,
    ...(stay.authority === "ses" ? (Object.keys(home) as PersonField[]) : []),
  ]);
  return [state.head, ...[...fields].sort(byCharacter).map((f) => [f, value(f)])];
}

/** Everything the screens say about a stay's check-in, from its answers and the settings. */
export function checkInOf(
  s: CheckInStay,
  wanted: CheckInSettings,
  now: string,
  fingerprint: (text: string) => string,
): CheckInView {
  const registers = wanted.register && s.arrivalDate >= (wanted.registerFrom ?? "");
  const authority = registers ? authorityOf(s.country) : null;
  const { settings, leftOut, mayLink, holdForLawOnly } = onChannel(wanted, {
    channel: s.channel,
    nights: dayNumber(s.departureDate) - dayNumber(s.arrivalDate),
    byLaw: authority !== null,
  });
  const stay: RegistrationStay = {
    authority,
    arrivalDate: s.arrivalDate,
    departureDate: s.departureDate,
    party: s.party ?? "family",
  };
  const booker = s.known[0];
  // where only names are asked, whoever booked has already given theirs
  const named = s.older.length > 0 ? s.older : booker?.firstName && booker.surname ? [booker] : [];
  const saved =
    s.people.length === 0 && authority === null
      ? named.map((n, i) =>
          personFrom(`known-${i}`, {
            firstName: n.firstName ?? null,
            surname: n.surname ?? null,
          }),
        )
      : s.people;
  const people = checkPeople(saved, stay);
  const coming = Math.max(1, s.coming ?? s.booked, saved.length);
  const signed =
    s.agreement !== null &&
    s.agreement.arrivalDate === s.arrivalDate &&
    s.agreement.departureDate === s.departureDate;
  const progress = checkInProgress(settings, authority !== null, {
    arrivalTime: s.arrivalTime,
    arrivalUnknown: s.arrivalUnknown,
    coming: s.forgotten ? 0 : coming,
    people: s.forgotten ? [] : people,
    signed,
  });

  const window =
    authority === null
      ? null
      : filingWindow(authority, {
          arrivalDate: s.arrivalDate,
          departureDate: s.departureDate,
          checkInTime: s.checkInTime,
          timezone: s.timezone,
        });
  const reported = people.filter((p) => p.reported === true);
  const unknown = coming > people.length || people.some((p) => p.reported === null);
  const complete = !unknown && people.every((p) => p.problems.length === 0);
  const head = headOf(saved, stay);
  const print = fingerprint(
    JSON.stringify([
      stay.arrivalDate,
      stay.departureDate,
      authority === "alloggiati" && reported.length > 1 ? stay.party : null,
      ...reported.map((p) => told(p, head!, stay)),
    ]),
  );
  return {
    authority,
    countryMissing: registers && (s.country ?? "") === "",
    stay,
    coming,
    people,
    progress,
    leftOut,
    mayLink,
    forgotten: s.forgotten,
    signedBefore: s.agreement !== null && !signed,
    held: codeHeld(
      settings,
      holdForLawOnly ? { done: progress.guestsLeft === 0 } : progress,
      s.released || dayNumber(dayIn(now, s.timezone)) > dayNumber(s.arrivalDate) + 1,
    ),
    filing:
      authority === null
        ? null
        : {
            state: s.forgotten
              ? s.filed
                ? "filed"
                : "nobody"
              : filingState({
                  reported: unknown ? null : reported.length,
                  complete,
                  filed: s.filed,
                  fingerprint: print,
                  window,
                  now,
                }),
            window,
            complete,
            people: reported.length,
            fingerprint: print,
          },
  };
}
