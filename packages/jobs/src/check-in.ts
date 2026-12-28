import {
  addressLine,
  alloggiatiFile,
  authorityOf,
  bookingReference,
  CHECK_IN_LINK,
  checkInOf,
  checkPeople,
  dayIn,
  fillRules,
  firstOfMonth,
  isSignature,
  keptUntil,
  LocalDate,
  parsePerson,
  rulesText,
  sesFile,
  sibaFile,
  unitOf,
  type Authority,
  type CheckInSettings,
  type CheckInView,
  type Clock,
  type Crypto,
  type Establishment,
  type Id,
  type Party,
  type PersonState,
  type RegistrationFile,
  type RulesValues,
  type SesPayment,
  type StayPerson,
  type Town,
} from "@pms/core";
import {
  asSystem,
  DrizzleAuditWriter,
  DrizzleBookingEngineRepository,
  DrizzleCheckInRepository,
  portfolioToday,
  rawRows,
  sql,
  withoutTenant,
  type CheckInRow,
  type CheckInScope,
  type Db,
  type Tx,
} from "@pms/db";
import type { Logger } from "@pms/runtime";
import { eachOrg } from "./each-org.js";
import { GUEST_LOCALES, guestMoney } from "./guest-format.js";
import { notifyTeam } from "./notifications.js";
import { guestLanguageOf } from "./stay-extra-phrases.js";

/**
 * Online check-in and guest registration (spec 10 §10.6a). What is asked, what is missing and
 * what the authority gets is worked out by `@pms/core`; this loads and saves around it. Every
 * change ends in `follow`, which writes down whether the check-in is done and the door code
 * free, for the reports, the front desk and the messages that only look at that.
 */
export interface CheckInDeps {
  clock: Clock;
  crypto: Crypto;
  /** Where the guest page lives; without it nothing can link there. */
  appUrl?: string;
}
type Reading = Pick<CheckInDeps, "clock" | "crypto">;

export type CheckInProblem =
  | "not_found"
  /** The listing, or the channel the guest booked on, does not ask for this. */
  | "not_asked"
  /** The answers were sent and deleted; nothing can be changed any more. */
  | "forgotten"
  | "too_many"
  /** The rules were changed while the guest was reading them. */
  | "rules_changed"
  | "not_signed"
  | "nothing_to_send";

export class CheckInError extends Error {
  constructor(
    readonly code: CheckInProblem,
    message: string,
  ) {
    super(message);
    this.name = "CheckInError";
  }
}

/** The most people one check-in is for; a larger group is several bookings. */
export const MOST_GUESTS = 30;

export interface StayCheckIn {
  row: CheckInRow;
  settings: CheckInSettings;
  view: CheckInView;
}

export const checkInRepo = (deps: Pick<CheckInDeps, "crypto">, tx: Tx, orgId: string) =>
  new DrizzleCheckInRepository(tx, orgId, deps.crypto);

function withView(deps: Reading, scope: CheckInScope, row: CheckInRow): StayCheckIn {
  const settings = scope.own.get(row.propertyId) ?? scope.portfolio;
  const view = checkInOf(row.stay, settings, deps.clock.now().toString(), (text) =>
    deps.crypto.sha256Hex(text),
  );
  return { row, settings, view };
}

/** One stay's check-in; `null` when there is no such booking. */
export async function checkInFor(
  deps: Reading,
  tx: Tx,
  orgId: string,
  bookingId: string,
): Promise<StayCheckIn | null> {
  const repo = checkInRepo(deps, tx, orgId);
  const row = await repo.stay(bookingId);
  return row && withView(deps, await repo.scope(), row);
}

/** Everyone who arrives between two days, both included, or is still there on the first. */
export async function checkInsArriving(
  deps: Reading,
  tx: Tx,
  orgId: string,
  from: string,
  to: string,
): Promise<StayCheckIn[]> {
  const repo = checkInRepo(deps, tx, orgId);
  const scope = await repo.scope();
  return (await repo.arriving(from, to)).map((row) => withView(deps, scope, row));
}

/** What the messages to a guest go by. */
export interface CheckInState {
  /** Something is missing, and this guest may be asked for it. */
  open: boolean;
  /** The way in waits for it. */
  held: boolean;
  /** Since when it does not, at a listing that keeps the door code back. */
  freeAt: string | null;
  /** When the guest last got the link to the form, from a rule, the autopilot or the team. */
  linkSentAt: string | null;
}

/** How far the check-in of several stays is; cancelled ones are left out. */
export async function checkInStates(
  deps: Reading,
  tx: Tx,
  orgId: string,
  bookingIds: readonly string[],
): Promise<ReadonlyMap<string, CheckInState>> {
  if (bookingIds.length === 0) return new Map<string, CheckInState>();
  const repo = checkInRepo(deps, tx, orgId);
  const scope = await repo.scope();
  return new Map(
    (await repo.stays(bookingIds)).map((row) => {
      const { settings, view } = withView(deps, scope, row);
      return [
        row.bookingId,
        {
          open: view.mayLink && !view.progress.done,
          held: view.held,
          freeAt: settings.holdCode ? row.codeFreeAt : null,
          linkSentAt: row.linkSentAt,
        },
      ];
    }),
  );
}

/** Whether any listing keeps the door code back; where none does, nobody has to look. */
export async function keepsCodes(
  deps: Pick<CheckInDeps, "crypto">,
  tx: Tx,
  orgId: string,
): Promise<boolean> {
  const { portfolio, own } = await checkInRepo(deps, tx, orgId).scope();
  return portfolio.holdCode || [...own.values()].some((s) => s.holdCode);
}

export const asksFor = (c: StayCheckIn, step: "arrival" | "guests" | "rules"): boolean =>
  c.view.progress.steps.some((s) => s.step === step);

// ---- how far it is ---------------------------------------------------------------------------

/** Writes down what an answer, a new date or a new setting changed. */
async function note(deps: Reading, tx: Tx, orgId: string, c: StayCheckIn): Promise<void> {
  const now = deps.clock.now().toString();
  const completedAt = c.view.progress.done ? (c.row.completedAt ?? now) : null;
  const codeFreeAt = c.view.held ? null : (c.row.codeFreeAt ?? now);
  if (completedAt === c.row.completedAt && codeFreeAt === c.row.codeFreeAt) return;
  await checkInRepo(deps, tx, orgId).progress(c.row.bookingId, { completedAt, codeFreeAt });
}

async function follow(
  deps: Reading,
  tx: Tx,
  orgId: string,
  bookingId: string,
): Promise<StayCheckIn> {
  const c = await toCome(deps, tx, orgId, bookingId);
  await note(deps, tx, orgId, c);
  if (c.view.progress.done && c.row.completedAt === null)
    await writeDown(deps, tx, orgId, bookingId, "checkin.completed", {
      steps: c.view.progress.steps.map((s) => s.step),
      guests: c.view.people.length,
    });
  return (await checkInFor(deps, tx, orgId, bookingId))!;
}

/** For the audit log, without a word about who the guests are. */
async function writeDown(
  deps: Reading,
  tx: Tx,
  orgId: string,
  bookingId: string,
  action: string,
  after: Record<string, unknown>,
): Promise<void> {
  await new DrizzleAuditWriter(tx, (s) => deps.crypto.sha256Hex(s)).append({
    orgId: orgId as Id,
    actor: { type: "guest", id: bookingId },
    action,
    subject: { kind: "booking", id: bookingId },
    after,
    surface: "guest_portal",
    occurredAt: deps.clock.now().toString(),
  });
}

/** A stay somebody still comes for. */
async function toCome(
  deps: Reading,
  tx: Tx,
  orgId: string,
  bookingId: string,
): Promise<StayCheckIn> {
  const c = await checkInFor(deps, tx, orgId, bookingId);
  if (!c) throw new CheckInError("not_found", "Booking not found");
  if (c.row.status === "cancelled")
    throw new CheckInError("not_asked", "This booking has been cancelled");
  return c;
}

/** After the dates of a stay changed: a signature was for the old ones. */
export async function followCheckIn(
  deps: Reading,
  tx: Tx,
  orgId: string,
  bookingId: string,
): Promise<void> {
  const c = await checkInFor(deps, tx, orgId, bookingId);
  if (c && (c.row.completedAt !== null || c.row.codeFreeAt !== null))
    await note(deps, tx, orgId, c);
}

/** After the settings changed: whoever has begun is as far as the new ones say. */
export async function followCheckInSettings(deps: Reading, tx: Tx, orgId: string): Promise<number> {
  const repo = checkInRepo(deps, tx, orgId);
  const scope = await repo.scope();
  const begun = await repo.begun(deps.clock.now().toString());
  for (const row of begun) await note(deps, tx, orgId, withView(deps, scope, row));
  return begun.length;
}

// ---- what the guest answers ------------------------------------------------------------------

/** The hour they come, or that they do not know it yet; the last word counts. */
export async function saveArrival(
  deps: Reading,
  tx: Tx,
  orgId: string,
  bookingId: string,
  a: { time: string | null; preferences?: string | null },
): Promise<StayCheckIn> {
  await toCome(deps, tx, orgId, bookingId);
  await checkInRepo(deps, tx, orgId).saveArrival(bookingId, {
    time: a.time,
    unknown: a.time === null,
    ...(a.preferences === undefined ? {} : { preferences: a.preferences }),
  });
  return follow(deps, tx, orgId, bookingId);
}

/** A town with the authority's code, wherever the guest's words leave no doubt which one it is. */
async function coded(
  country: string | null,
  town: Town | null,
  hint: { postalCode?: string | null; on?: string | null } = {},
): Promise<Town | null> {
  if (town === null) return null;
  const places = await import("@pms/core/places");
  if (!places.hasTownCodes(country)) return { name: town.name, code: null, province: null };
  const picked = town.code === null ? null : places.townByCode(country, town.code);
  if (picked) return picked;
  const answer = places.findTown(country, town.name, { ...hint, province: town.province });
  return answer.kind === "found"
    ? answer.town
    : { name: town.name, code: null, province: town.province };
}

export type TownField = "birthPlace" | "documentPlace" | "residenceCity";
const TOWN_COUNTRY = {
  birthPlace: "birthCountry",
  documentPlace: "documentCountry",
  residenceCity: "residenceCountry",
} as const;

/** The towns a guest may have meant, for a field nobody could be sure about. */
export async function townChoices(person: StayPerson, field: TownField): Promise<readonly Town[]> {
  const town = person[field];
  const country = person[TOWN_COUNTRY[field]];
  if (town === null || town.code !== null) return [];
  const places = await import("@pms/core/places");
  if (!places.hasTownCodes(country)) return [];
  const answer = places.findTown(country, town.name, {
    province: town.province,
    postalCode: field === "residenceCity" ? person.postalCode : null,
    on: field === "birthPlace" ? person.birthDate : null,
  });
  return answer.kind === "choose" ? answer.towns : [];
}

/** Only what is asked of this person is kept: a passport number typed too early is not. */
function onlyAsked(state: PersonState): StayPerson {
  const p = state.person;
  return parsePerson(p.id, {
    sameHome: p.sameHome,
    ...Object.fromEntries(state.asked.map((f) => [f, p[f]])),
  });
}

async function guests(
  deps: Reading,
  tx: Tx,
  orgId: string,
  bookingId: string,
): Promise<StayCheckIn> {
  const c = await toCome(deps, tx, orgId, bookingId);
  if (!asksFor(c, "guests")) throw new CheckInError("not_asked", "No guests are asked for");
  if (c.view.forgotten) throw new CheckInError("forgotten", "These answers were sent and deleted");
  return c;
}

/**
 * One guest, complete or not: what they typed is never lost. The id comes with the form, so the
 * same form sent twice is still one guest.
 */
export async function savePerson(
  deps: Reading,
  tx: Tx,
  orgId: string,
  bookingId: string,
  answers: StayPerson,
): Promise<{ checkIn: StayCheckIn; person: PersonState }> {
  const c = await guests(deps, tx, orgId, bookingId);
  const { people } = c.row.stay;
  const isNew = !people.some((p) => p.id === answers.id);
  if (isNew && people.length >= MOST_GUESTS)
    throw new CheckInError("too_many", `At most ${MOST_GUESTS} guests`);
  const person: StayPerson = {
    ...answers,
    birthPlace: await coded(answers.birthCountry, answers.birthPlace, { on: answers.birthDate }),
    documentPlace: await coded(answers.documentCountry, answers.documentPlace),
    residenceCity: await coded(answers.residenceCountry, answers.residenceCity, {
      postalCode: answers.postalCode,
    }),
  };
  const all = isNew ? [...people, person] : people.map((p) => (p.id === person.id ? person : p));
  const state = checkPeople(all, c.view.stay).find((s) => s.person === person)!;
  const saved = await checkInRepo(deps, tx, orgId).savePerson(
    bookingId,
    onlyAsked(state),
    c.view.authority,
  );
  if (!saved) throw new CheckInError("not_found", "Guest not found");
  const checkIn = await follow(deps, tx, orgId, bookingId);
  return { checkIn, person: checkIn.view.people.find((p) => p.person.id === person.id)! };
}

/** Everyone's name in one go, where nothing else is asked. */
export async function saveNames(
  deps: Reading,
  tx: Tx,
  orgId: string,
  bookingId: string,
  names: ReadonlyArray<{ id: string; firstName: string | null; surname: string | null }>,
): Promise<StayCheckIn> {
  const c = await guests(deps, tx, orgId, bookingId);
  if (c.view.authority !== null)
    throw new CheckInError("not_asked", "This listing asks for more than names");
  if (names.length > MOST_GUESTS)
    throw new CheckInError("too_many", `At most ${MOST_GUESTS} guests`);
  const repo = checkInRepo(deps, tx, orgId);
  const listed = names.filter((n) => (n.firstName ?? "").trim() || (n.surname ?? "").trim());
  for (const old of c.row.stay.people)
    if (!listed.some((n) => n.id === old.id)) await repo.removePerson(bookingId, old.id);
  for (const n of listed)
    if (!(await repo.savePerson(bookingId, parsePerson(n.id, n), null)))
      throw new CheckInError("not_found", "Guest not found");
  return follow(deps, tx, orgId, bookingId);
}

/** How many come and how they belong together. More than were booked is news to the host. */
export async function saveParty(
  deps: Reading,
  tx: Tx,
  orgId: string,
  bookingId: string,
  p: { coming?: number; party?: Party },
): Promise<StayCheckIn> {
  const c = await guests(deps, tx, orgId, bookingId);
  const coming =
    p.coming === undefined
      ? undefined
      : Math.max(1, c.row.stay.people.length, Math.min(MOST_GUESTS, Math.trunc(p.coming)));
  await checkInRepo(deps, tx, orgId).saveParty(bookingId, {
    ...(coming === undefined ? {} : { coming }),
    ...(p.party === undefined ? {} : { party: p.party }),
  });
  const { booked } = c.row.stay;
  if (coming !== undefined && booked > 0 && coming > booked && coming > c.view.coming)
    await notifyTeam(tx, orgId, deps.clock.now().toString(), {
      kind: "more_guests",
      to: null,
      propertyId: c.row.propertyId,
      params: {
        booked: String(booked),
        coming: String(coming),
        reference: referenceOf(c.row),
        arrival: c.row.stay.arrivalDate,
      },
      path: `/reservations/${bookingId}`,
      ref: { bookingId },
      dedupeKey: `${bookingId}:${coming}`,
    });
  return follow(deps, tx, orgId, bookingId);
}

/** Somebody who does not come after all. */
export async function removePerson(
  deps: Reading,
  tx: Tx,
  orgId: string,
  bookingId: string,
  /** `null`: somebody who has not been named yet. */
  personId: string | null,
): Promise<StayCheckIn> {
  const c = await guests(deps, tx, orgId, bookingId);
  if (c.view.coming <= 1) return c;
  const repo = checkInRepo(deps, tx, orgId);
  if (personId !== null) await repo.removePerson(bookingId, personId);
  await repo.saveParty(bookingId, { coming: c.view.coming - 1 });
  return follow(deps, tx, orgId, bookingId);
}

/** The team hands over the code without the rest, or takes that back. */
export async function letIn(
  deps: Reading,
  tx: Tx,
  orgId: string,
  bookingId: string,
  yes: boolean,
  userId: string | null,
): Promise<StayCheckIn> {
  await toCome(deps, tx, orgId, bookingId);
  await checkInRepo(deps, tx, orgId).release(
    bookingId,
    yes ? deps.clock.now().toString() : null,
    userId,
  );
  return follow(deps, tx, orgId, bookingId);
}

export const referenceOf = (row: Pick<CheckInRow, "reference" | "bookingId">): string =>
  row.reference ?? bookingReference(row.bookingId);

// ---- the rules -------------------------------------------------------------------------------

export interface RulesForStay {
  locale: string;
  text: string;
  /** Of the text: the guest signs the words they read, or reads them again. */
  hash: string;
  missing: readonly string[];
  unknown: readonly string[];
}

/** The rules as this guest reads them, in their language where the host wrote it. */
export async function rulesFor(
  deps: Reading,
  tx: Tx,
  c: StayCheckIn,
  language: string | null,
): Promise<RulesForStay | null> {
  const place = await placeOf(tx, c.row.propertyId);
  const chosen = rulesText(c.settings, language, place?.locale ?? "en");
  if (!chosen) return null;
  const filled = fillRules(chosen.text, valuesFor(c, chosen.locale, place));
  return { locale: chosen.locale, ...filled, hash: deps.crypto.sha256Hex(filled.text) };
}

/**
 * What the variables of the rules stand for in the next stay of a listing, or of any, by the
 * language of the text: the host sees what a guest will read while they write it.
 */
export async function rulesSample(
  deps: Reading,
  tx: Tx,
  orgId: string,
  propertyId: string | null,
  locales: readonly string[],
): Promise<Readonly<Record<string, RulesValues>> | null> {
  const next = await checkInRepo(deps, tx, orgId).nextArrival(
    deps.clock.now().toString(),
    propertyId,
  );
  const c = next && (await checkInFor(deps, tx, orgId, next));
  if (!c) return null;
  const place = await placeOf(tx, c.row.propertyId);
  return Object.fromEntries(locales.map((l) => [l, valuesFor(c, l, place)]));
}

interface Place {
  address: Record<string, unknown> | null;
  settings: Record<string, unknown> | null;
  locale: string | null;
}
const placeOf = async (tx: Tx, propertyId: string): Promise<Place | undefined> =>
  (
    await rawRows<Place>(
      tx,
      sql`select p.address, p.settings, o.locale from property p join organization o on o.id = p.org_id
          where p.id = ${propertyId}`,
    )
  )[0];

function valuesFor(
  c: StayCheckIn,
  locale: string,
  place: Pick<Place, "address" | "settings"> | undefined,
): RulesValues {
  const { row, view } = c;
  const language = guestLanguageOf(locale);
  const { arrivalDate, departureDate } = view.stay;
  const day = (iso: string): string =>
    firstOfMonth(
      new Intl.DateTimeFormat(GUEST_LOCALES[language], {
        dateStyle: "full",
        timeZone: "UTC",
      }).format(new Date(`${iso}T00:00:00Z`)),
      language,
    );
  const head = view.people.find((p) => p.head)?.person;
  const booker = row.stay.known[0];
  const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
  const content = (place?.settings?.content ?? {}) as Record<string, unknown>;
  return {
    "guest.first_name": head?.firstName ?? booker?.firstName ?? "",
    "guest.last_name": head?.surname ?? booker?.surname ?? "",
    "booking.arrival": day(arrivalDate),
    "booking.departure": day(departureDate),
    "booking.nights": String(
      LocalDate.parse(arrivalDate).daysUntil(LocalDate.parse(departureDate)),
    ),
    "booking.guests": String(view.coming),
    "booking.total": guestMoney(language, row.totalMinor, row.currency),
    "booking.reference": referenceOf(row),
    "property.name": row.propertyTitle,
    "property.address": addressLine(place?.address),
    "property.check_in_time": row.stay.checkInTime,
    "property.check_out_time": row.checkOutTime,
    "property.contact_phone": text(content.phone) || text(place?.settings?.contact_phone),
  };
}

/**
 * The guest agrees: their name, a drawn signature where they could draw one, and the words as
 * they read them. A simple electronic signature in the sense of eIDAS, and nothing more.
 */
export async function signRules(
  deps: Reading,
  tx: Tx,
  orgId: string,
  bookingId: string,
  a: {
    language: string | null;
    signer: string;
    signature: string | null;
    /** Of the text on the page they signed. */
    hash: string;
    ip: string | null;
    userAgent: string | null;
  },
): Promise<StayCheckIn> {
  const c = await toCome(deps, tx, orgId, bookingId);
  if (!asksFor(c, "rules")) throw new CheckInError("not_asked", "No signature is asked for");
  const rules = await rulesFor(deps, tx, c, a.language);
  if (!rules || rules.hash !== a.hash)
    throw new CheckInError("rules_changed", "The rules have changed; read them again");
  const signer = a.signer.replace(/\s+/g, " ").trim().slice(0, 200);
  if ([...signer.matchAll(/\p{L}/gu)].length < 2)
    throw new CheckInError("not_signed", "Write your name to sign");
  await checkInRepo(deps, tx, orgId).sign({
    bookingId,
    locale: rules.locale,
    text: rules.text,
    signer,
    signature: a.signature !== null && isSignature(a.signature) ? a.signature : null,
    ip: a.ip,
    userAgent: a.userAgent,
    arrivalDate: c.view.stay.arrivalDate,
    departureDate: c.view.stay.departureDate,
    signedAt: deps.clock.now().toString(),
  });
  await writeDown(deps, tx, orgId, bookingId, "checkin.signed", {
    locale: rules.locale,
    textHash: rules.hash,
    drawn: a.signature !== null && isSignature(a.signature),
  });
  return follow(deps, tx, orgId, bookingId);
}

// ---- the link --------------------------------------------------------------------------------

/** The guest's own link to the form; `null` when nothing is asked or they may not get one. */
export async function checkInLink(
  deps: CheckInDeps,
  tx: Tx,
  orgId: string,
  c: StayCheckIn,
): Promise<string | null> {
  if (!deps.appUrl || c.row.status === "cancelled") return null;
  if (!c.view.mayLink || c.view.progress.steps.length === 0) return null;
  const token = await new DrizzleBookingEngineRepository(tx, orgId, deps.crypto).stayToken(
    c.row.bookingId,
    deps.clock.now().toString(),
  );
  return token ? `${deps.appUrl}${CHECK_IN_LINK}${token}` : null;
}

// ---- telling the authority -------------------------------------------------------------------

export interface DueRegistration {
  checkIn: StayCheckIn;
  filing: NonNullable<CheckInView["filing"]>;
  /** Goes into the next file of its unit. */
  inFile: boolean;
  /** Italy's upload only takes arrivals of today and yesterday: this one has to be typed in. */
  byHand: boolean;
}

/** What one file is about, and the stays that belong in it. */
export interface RegistrationUnit {
  /** `null`: nothing is sent, or the listing has no number from the authority yet. */
  key: string | null;
  authority: Authority;
  listings: Array<{ id: string; title: string }>;
  establishment: Establishment | null;
  /** The number the next file gets, where the authority counts them. */
  number: number | null;
  stays: DueRegistration[];
}

/** How far back a stay nobody reported is still shown, and how far ahead the next ones are. */
const LOOK_BACK_DAYS = 35;
const LOOK_AHEAD_DAYS = 7;
/** A report stays in sight this long, unless something changes afterwards. */
const FILED_DAYS = 7;

/** Everyone the authorities have to hear of, by the file they go into. */
export async function registrations(
  deps: Reading,
  tx: Tx,
  orgId: string,
): Promise<RegistrationUnit[]> {
  const repo = checkInRepo(deps, tx, orgId);
  const now = await portfolioToday(tx, orgId, deps.clock);
  const scope = await repo.scope();
  const listings = (await repo.places()).filter(
    (p) => (scope.own.get(p.id) ?? scope.portfolio).register && authorityOf(p.country) !== null,
  );
  const stays = (
    await repo.toReport(
      listings.map((p) => p.id),
      {
        from: now.minusDays(LOOK_BACK_DAYS).toString(),
        to: now.plusDays(LOOK_AHEAD_DAYS).toString(),
        filedSince: now.minusDays(FILED_DAYS).toString(),
      },
    )
  ).map((row) => withView(deps, scope, row));
  const establishments = await repo.establishments();
  const units = new Map<string, RegistrationUnit>();
  for (const c of stays) {
    const { authority, filing } = c.view;
    if (authority === null || filing === null || filing.state === "nobody") continue;
    const { propertyId, propertyTitle } = c.row;
    const establishment = establishments.get(propertyId) ?? null;
    const key = unitOf(authority, propertyId, establishment ?? undefined);
    // whatever has no number of its own yet is one line of work: getting the numbers
    const group = key ?? authority;
    let unit = units.get(group);
    if (!unit) {
      unit = {
        key,
        authority,
        listings: [],
        establishment: key === null ? null : establishment,
        number: null,
        stays: [],
      };
      units.set(group, unit);
    }
    if (!unit.listings.some((l) => l.id === propertyId))
      unit.listings.push({ id: propertyId, title: propertyTitle });
    const yesterday = deps.clock.today(c.row.stay.timezone).minusDays(1).toString();
    const byHand = authority === "alloggiati" && c.view.stay.arrivalDate < yesterday;
    unit.stays.push({
      checkIn: c,
      filing,
      byHand,
      inFile:
        key !== null &&
        !byHand &&
        filing.complete &&
        ["open", "late", "changed"].includes(filing.state),
    });
  }
  for (const u of units.values())
    if (u.authority === "siba" && u.key !== null) {
      // every listing of the unit counts, also one without a guest this week
      const same = [...establishments]
        .filter(([id, e]) => unitOf("siba", id, e) === u.key)
        .map(([id, e]) => ({ id, last: Number(e.lastFile || 0) }));
      const sent = await repo.lastFileNumber(same.map((x) => x.id));
      u.number = Math.max(sent, ...same.map((x) => x.last)) + 1;
    }
  return [...units.values()];
}

/** How the stay is paid, in the words of the Spanish form. */
function sesPayment(row: Pick<CheckInRow, "collect" | "paidBy">): SesPayment {
  if (row.collect === "ota" || row.paidBy === "ota_collected" || row.paidBy === "virtual_card")
    return "PLATF";
  if (row.paidBy === "card") return "TARJT";
  if (row.paidBy === "bank_transfer") return "TRANS";
  return row.paidBy === "cash" ? "EFECT" : "DESTI";
}

/** The file for a unit's own upload page, with every stay that can be reported now. */
export async function registrationFile(
  deps: Reading,
  tx: Tx,
  orgId: string,
  key: string,
): Promise<{ file: RegistrationFile; bookingIds: string[]; unit: RegistrationUnit }> {
  const unit = (await registrations(deps, tx, orgId)).find((u) => u.key === key);
  const stays = (unit?.stays ?? []).filter((s) => s.inFile).map((s) => s.checkIn);
  if (!unit || stays.length === 0)
    throw new CheckInError("nothing_to_send", "No stay is ready to be reported");
  const today = deps.clock.today(stays[0]!.row.stay.timezone).toString();
  const heard = (c: StayCheckIn) => c.view.people.filter((p) => p.reported === true);
  const head = (c: StayCheckIn) => c.view.people.find((p) => p.head)!.person;
  let file: RegistrationFile;
  switch (unit.authority) {
    case "siba":
      file = sibaFile(
        unit.establishment!,
        stays.flatMap((c) =>
          heard(c).map((p) => ({
            person: p.person,
            arrivalDate: c.view.stay.arrivalDate,
            departureDate: c.view.stay.departureDate,
          })),
        ),
        unit.number ?? 1,
        today,
      );
      break;
    case "ses":
      file = sesFile(
        unit.establishment!.code,
        stays.map((c) => ({
          reference: referenceOf(c.row),
          bookedOn: c.row.bookedOn,
          arrivalDate: c.view.stay.arrivalDate,
          arrivalTime: (c.row.stay.arrivalTime ?? c.row.stay.checkInTime).slice(0, 5),
          departureDate: c.view.stay.departureDate,
          departureTime: c.row.checkOutTime.slice(0, 5),
          rooms: c.row.propertyKind === "hotel" ? c.row.rooms : 0,
          payment: sesPayment(c.row),
          people: c.view.people.map((p) => p.person),
          head: head(c),
          children: new Set(c.view.people.filter((p) => p.child).map((p) => p.person.id)),
        })),
        today,
      );
      break;
    case "alloggiati":
      file = alloggiatiFile(
        stays.map((c) => ({
          arrivalDate: c.view.stay.arrivalDate,
          departureDate: c.view.stay.departureDate,
          party: c.view.stay.party,
          people: c.view.people.map((p) => p.person),
          head: head(c),
        })),
        today,
      );
      break;
    case "police_form":
      throw new CheckInError("nothing_to_send", "In France the host keeps the signed forms");
  }
  return { file, bookingIds: stays.map((c) => c.row.bookingId), unit };
}

/**
 * The host has told the authority. What was sent is kept as a fingerprint, so that a stay that
 * changes afterwards says so; `fingerprint` is the one of the page the file was made on.
 */
export async function markSent(
  deps: Reading,
  tx: Tx,
  orgId: string,
  input: {
    stays: ReadonlyArray<{ bookingId: string; fingerprint?: string }>;
    number?: number | null;
    userId: string | null;
  },
): Promise<string[]> {
  const repo = checkInRepo(deps, tx, orgId);
  const scope = await repo.scope();
  const rows = new Map(
    (await repo.stays(input.stays.map((s) => s.bookingId))).map((r) => [r.bookingId, r]),
  );
  const at = deps.clock.now().toString();
  const sent: string[] = [];
  for (const s of input.stays) {
    const row = rows.get(s.bookingId);
    const c = row && withView(deps, scope, row);
    if (!c?.view.filing || c.view.authority === null || c.view.filing.state === "nobody") continue;
    await repo.file({
      propertyId: c.row.propertyId,
      bookingId: s.bookingId,
      authority: c.view.authority,
      number: c.view.authority === "siba" ? (input.number ?? null) : null,
      people: c.view.filing.people,
      fingerprint: s.fingerprint ?? c.view.filing.fingerprint,
      at,
      userId: input.userId,
    });
    sent.push(s.bookingId);
  }
  if (sent.length === 0) throw new CheckInError("nothing_to_send", "Nothing to mark as sent");
  return sent;
}

/** "I have not sent it after all." */
export async function unmarkSent(
  deps: Reading,
  tx: Tx,
  orgId: string,
  bookingId: string,
): Promise<void> {
  const c = await toCome(deps, tx, orgId, bookingId);
  if (c.view.forgotten)
    throw new CheckInError("forgotten", "The answers have been deleted since they were sent");
  await checkInRepo(deps, tx, orgId).unfile(bookingId);
}

// ---- keeping no longer than allowed ----------------------------------------------------------

/**
 * Every night: the answers about guests go on the day the law of the listing's country says
 * (`keptUntil`), in Italy as soon as they have been sent, and at once when nobody comes after
 * all. That they were given and sent stays.
 */
export async function forgetAnswers(deps: {
  db: Db;
  clock: Clock;
  crypto: Crypto;
  log: Logger;
}): Promise<{ stays: number }> {
  const at = deps.clock.now().toString();
  const orgs = await withoutTenant(deps.db, (tx) =>
    rawRows<{ id: string }>(tx, sql`select distinct org_id as id from pre_checkin`),
  );
  const forget = (orgId: string) =>
    asSystem(deps.db, orgId, async (tx) => {
      const repo = checkInRepo(deps, tx, orgId);
      let gone = 0;
      for (const k of await repo.kept(at.slice(0, 10))) {
        const today = deps.clock.today(k.timezone).toString();
        const filedOn = k.filedAt === null ? null : dayIn(k.filedAt, k.timezone);
        const nobodyCame = k.cancelled && filedOn === null;
        if (!nobodyCame && today <= keptUntil(k.authority, k.departureDate, filedOn)) continue;
        await repo.forget(k.bookingId, at);
        gone++;
      }
      return gone;
    });
  const done = await eachOrg(
    deps.log,
    "retention.answers",
    orgs.map((o) => o.id),
    forget,
  );
  const stays = done.reduce((n, k) => n + k, 0);
  if (stays > 0) deps.log.info({ stays }, "checkin.answers_deleted");
  return { stays };
}
