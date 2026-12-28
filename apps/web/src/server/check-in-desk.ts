import { getTranslations } from "next-intl/server";
import {
  authorityOf,
  bookingBalance,
  LocalDate,
  type Authority,
  type BalanceState,
  type CheckInStep,
  type FilingState,
  type LeftOut,
} from "@pms/core";
import { DrizzleReservationRepository, rawRows, sql } from "@pms/db";
import {
  askForCheckIn,
  asksFor,
  askText,
  CheckInError,
  checkInFor,
  checkInRepo,
  checkInsArriving,
  guestLanguageOf,
  letIn,
  markSent,
  notAsked,
  registrationFile,
  registrations,
  unmarkSent,
  type CheckInDeps,
  type CheckInProblem,
  type DueRegistration,
  type NotAsked,
  type RegistrationUnit,
  type StayCheckIn,
} from "@pms/jobs";
import { missingOf, personName, type SayCheckIn } from "../components/check-in-text";
import { container } from "./container";
import { HttpProblem } from "./errors";
import { queueDelivery } from "./inbox";
import type { ActorCtx } from "./with-permission";

/**
 * The host's side of the online check-in (spec 10 §10.6a): who arrives and what is still
 * missing, what an authority has to hear of and by when. What is loaded here for the board and
 * the reservation names people and questions, never an answer: those need `booking:read_pii`
 * and live in `check-in-sheets.ts`.
 */
export async function checkInDeps(): Promise<CheckInDeps> {
  const c = await container();
  return { clock: c.clock, crypto: c.crypto, appUrl: c.config.NEXT_PUBLIC_APP_URL };
}

const STATUS: Readonly<Record<CheckInProblem, number>> = {
  not_found: 404,
  not_asked: 409,
  forgotten: 409,
  too_many: 400,
  rules_changed: 409,
  not_signed: 400,
  nothing_to_send: 409,
};
/** A rule that says no is an answer the page shows, not a crash. */
export async function asProblem<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (e) {
    if (e instanceof CheckInError) throw new HttpProblem(STATUS[e.code], e.code, e.message);
    throw e;
  }
}

/** Arrivals the board shows, today included. */
export const DESK_DAYS = 7;
/** Whoever got the link this recently is left out when the team writes to everybody. */
const JUST_ASKED_MS = 20 * 3_600_000;

/** A guest whose answers are not complete; `fields` is null while nobody has begun with them. */
export interface MissingGuest {
  name: string;
  fields: string[] | null;
}

/** A message to a guest as it will be sent, with the language it is in as the team calls it. */
export interface Ask {
  text: string;
  lang: string;
  language: string;
}

export interface DeskStay {
  bookingId: string;
  propertyId: string;
  propertyTitle: string;
  timezone: string;
  guestName: string;
  channel: string | null;
  arrivalDate: string;
  departureDate: string;
  arrivalTime: string | null;
  arrivalUnknown: boolean;
  coming: number;
  steps: ReadonlyArray<{ step: CheckInStep; done: boolean }>;
  done: boolean;
  missing: MissingGuest[];
  /** What the listing asks for and this guest is not asked, because of where they booked. */
  leftOut: readonly LeftOut[];
  forgotten: boolean;
  held: boolean;
  linkSentAt: string | null;
  /** What goes out when the team asks; null when nobody can, or has to. */
  ask: Ask | null;
  askNot: NotAsked | null;
}

function missingGuests(c: StayCheckIn, t: SayCheckIn): MissingGuest[] {
  const { people, coming, forgotten } = c.view;
  if (forgotten || !asksFor(c, "guests")) return [];
  return [
    ...people.flatMap((p, i) =>
      p.problems.length === 0
        ? []
        : [{ name: personName(p.person, i + 1, t), fields: missingOf(p, t) }],
    ),
    ...Array.from({ length: Math.max(0, coming - people.length) }, (_, i) => ({
      name: t("guestN", { n: people.length + i + 1 }),
      fields: null,
    })),
  ];
}

interface Reader {
  t: SayCheckIn;
  locale: string;
  appUrl: string;
}
async function readerOf(ctx: ActorCtx, deps: CheckInDeps): Promise<Reader> {
  const t = await getTranslations({ locale: ctx.locale, namespace: "checkIn" });
  return { t: t as unknown as SayCheckIn, locale: ctx.locale, appUrl: deps.appUrl ?? "" };
}

function askOf(c: StayCheckIn, { locale, appUrl }: Reader): Ask {
  const lang = guestLanguageOf(c.row.guestLanguage);
  return {
    text: askText(c, `${appUrl}/guest/check-in`),
    lang,
    language: new Intl.DisplayNames([locale], { type: "language" }).of(lang) ?? lang,
  };
}

function deskStay(c: StayCheckIn, reader: Reader): DeskStay {
  const { row, view } = c;
  const why = notAsked(c);
  return {
    bookingId: row.bookingId,
    propertyId: row.propertyId,
    propertyTitle: row.propertyTitle,
    timezone: row.stay.timezone,
    guestName: row.guestName,
    channel: row.channel,
    arrivalDate: view.stay.arrivalDate,
    departureDate: view.stay.departureDate,
    arrivalTime: row.stay.arrivalTime?.slice(0, 5) ?? null,
    arrivalUnknown: row.stay.arrivalUnknown,
    coming: view.coming,
    steps: view.progress.steps,
    done: view.progress.done,
    missing: missingGuests(c, reader.t),
    leftOut: view.leftOut,
    forgotten: view.forgotten,
    held: view.held,
    linkSentAt: row.linkSentAt,
    ask: why === null ? askOf(c, reader) : null,
    askNot: why,
  };
}

// ---- what an authority has to hear of --------------------------------------------------------

export interface DeskFiling {
  bookingId: string;
  propertyId: string;
  propertyTitle: string;
  guestName: string;
  arrivalDate: string;
  timezone: string;
  state: FilingState;
  /** Before this nobody has come yet; after `due` it is late. */
  from: string | null;
  due: string | null;
  /** How many people of the stay the authority hears of. */
  people: number;
  fingerprint: string;
  inFile: boolean;
  byHand: boolean;
  missing: MissingGuest[];
  sent: { at: string; by: string | null; number: number | null } | null;
  ask: Ask | null;
  linkSentAt: string | null;
}

export interface DeskUnit {
  id: string;
  /** Names the file; null when nothing is sent, or for every listing whose numbers are missing. */
  key: string | null;
  authority: Authority;
  listings: Array<{ id: string; title: string }>;
  number: number | null;
  stays: DeskFiling[];
}

/** What needs the host first: late, then ready, then waiting for answers, the rest after. */
const URGENCY: Readonly<Record<FilingState, number>> = {
  late: 0,
  changed: 1,
  open: 2,
  answers: 3,
  later: 4,
  form: 5,
  filed: 6,
  nobody: 7,
};

function deskFiling(d: DueRegistration, reader: Reader): DeskFiling {
  const { row } = d.checkIn;
  const s = deskStay(d.checkIn, reader);
  return {
    bookingId: s.bookingId,
    propertyId: s.propertyId,
    propertyTitle: s.propertyTitle,
    guestName: s.guestName,
    arrivalDate: s.arrivalDate,
    timezone: s.timezone,
    state: d.filing.state,
    from: d.filing.window?.from ?? null,
    due: d.filing.window?.due ?? null,
    people: d.filing.people,
    fingerprint: d.filing.fingerprint,
    inFile: d.inFile,
    byHand: d.byHand,
    missing: s.missing,
    sent: row.filing && { at: row.filing.at, by: row.filing.byName, number: row.filing.number },
    ask: s.ask,
    linkSentAt: s.linkSentAt,
  };
}

const deskUnit = (u: RegistrationUnit, reader: Reader): DeskUnit => ({
  id: u.key ?? u.authority,
  key: u.key,
  authority: u.authority,
  listings: u.listings,
  number: u.number,
  stays: u.stays
    .map((d) => deskFiling(d, reader))
    .sort(
      (a, b) =>
        URGENCY[a.state] - URGENCY[b.state] ||
        (a.due ?? a.arrivalDate).localeCompare(b.due ?? b.arrivalDate) ||
        a.bookingId.localeCompare(b.bookingId),
    ),
});

/** The units the authorities have to hear from, as the board and the API show them. */
export async function deskUnits(ctx: ActorCtx): Promise<DeskUnit[]> {
  const deps = await checkInDeps();
  const reader = await readerOf(ctx, deps);
  const units = (await registrations(deps, ctx.tx, ctx.orgId)).map((u) => deskUnit(u, reader));
  const first = (u: DeskUnit) => Math.min(...u.stays.map((s) => URGENCY[s.state]));
  return units.sort((a, b) => first(a) - first(b) || a.id.localeCompare(b.id));
}

// ---- the board -------------------------------------------------------------------------------

export interface DeskArrival extends DeskStay {
  balance: BalanceState;
  currency: string;
  code: { state: "held" | "sent" | "ready" | "none"; from: string | null };
}

export interface CheckInDesk {
  today: string;
  now: string;
  arrivals: DeskArrival[];
  inHouse: DeskArrival[];
  units: DeskUnit[];
  /** Listings in a country that wants to hear of guests, where nobody switched that on. */
  couldRegister: Array<{ authority: Authority; listings: number }>;
  /** Listings that would report their guests if their address said which country they are in. */
  noCountry: Array<{ id: string; title: string }>;
  /** Who gets the link when the team writes to everybody at once. */
  toAsk: string[];
  hasHotel: boolean;
}

/** Today at the first listing: the day the board is about. */
export async function portfolioToday(
  ctx: ActorCtx,
  deps: Pick<CheckInDeps, "clock">,
): Promise<LocalDate> {
  const [first] = await rawRows<{ timezone: string }>(
    ctx.tx,
    sql`select timezone from property where archived_at is null order by created_at limit 1`,
  );
  return deps.clock.today(first?.timezone ?? "UTC");
}

export async function checkInDesk(ctx: ActorCtx): Promise<CheckInDesk> {
  const deps = await checkInDeps();
  const reader = await readerOf(ctx, deps);
  const day = await portfolioToday(ctx, deps);
  const now = deps.clock.now().toString();
  const today = day.toString();
  const stays = await checkInsArriving(
    deps,
    ctx.tx,
    ctx.orgId,
    today,
    day.plusDays(DESK_DAYS - 1).toString(),
  );
  const facts = await new DrizzleReservationRepository(ctx.tx, ctx.orgId, deps.crypto).arrivalFacts(
    stays.map((c) => c.row.bookingId),
  );
  const rows = stays.map((c): DeskArrival => {
    const s = deskStay(c, reader);
    const f = facts.get(s.bookingId);
    const issued = f?.codeMasked ? f.codeValidFrom : null;
    return {
      ...s,
      currency: f?.currency ?? c.row.currency,
      balance: f
        ? bookingBalance({
            status: f.status,
            paymentCollect: f.paymentCollect,
            totalMinor: f.totalAmountMinor,
            roomChargesMinor: f.roomChargesMinor,
            otherChargesMinor: f.otherChargesMinor,
            paidMinor: f.paidMinor,
          })
        : { kind: "none" },
      code: {
        state: s.held
          ? "held"
          : issued === null
            ? "none"
            : f?.codeDelivery === "delivered"
              ? "sent"
              : "ready",
        from: issued,
      },
    };
  });
  const arrivals = rows.filter((r) => r.arrivalDate >= today);
  const repo = checkInRepo(deps, ctx.tx, ctx.orgId);
  const scope = await repo.scope();
  const places = (await repo.places()).map((p) => ({
    ...p,
    register: (scope.own.get(p.id) ?? scope.portfolio).register,
    authority: authorityOf(p.country),
  }));
  const could = new Map<Authority, number>();
  for (const p of places)
    if (p.authority !== null && !p.register)
      could.set(p.authority, (could.get(p.authority) ?? 0) + 1);
  const [hotel] = await rawRows<{ n: number }>(
    ctx.tx,
    sql`select count(*)::int as n from property where kind = 'hotel' and archived_at is null`,
  );
  return {
    today,
    now,
    arrivals,
    inHouse: rows.filter((r) => r.arrivalDate < today),
    units: await deskUnits(ctx),
    couldRegister: [...could].map(([authority, listings]) => ({ authority, listings })),
    noCountry: places
      .filter((p) => p.register && p.country === null)
      .map((p) => ({ id: p.id, title: p.title })),
    toAsk: arrivals
      .filter(
        (r) =>
          r.ask !== null &&
          (r.linkSentAt === null || Date.parse(now) - Date.parse(r.linkSentAt) > JUST_ASKED_MS),
      )
      .map((r) => r.bookingId),
    hasHotel: (hotel?.n ?? 0) > 0,
  };
}

// ---- what the team does ----------------------------------------------------------------------

/** Writes to one guest about their check-in, in their language and with their own link. */
export async function askGuest(
  ctx: ActorCtx,
  bookingId: string,
): Promise<{ messageId: string; text: string }> {
  const deps = await checkInDeps();
  const { messageId, text } = await askForCheckIn(deps, ctx.tx, ctx.orgId, bookingId, ctx.userId);
  await queueDelivery(ctx, messageId);
  return { messageId, text };
}

/**
 * Writes to several guests whose check-in is not done. Whoever finished it since the page was
 * opened is left alone.
 */
export async function askGuests(ctx: ActorCtx, bookingIds: readonly string[]): Promise<string[]> {
  const asked: string[] = [];
  for (const id of new Set(bookingIds)) {
    try {
      await askGuest(ctx, id);
      asked.push(id);
    } catch (e) {
      if (!(e instanceof CheckInError)) throw e;
    }
  }
  if (asked.length === 0)
    throw new HttpProblem(409, "not_asked", "None of these guests has anything left to do");
  return asked;
}

/** The booking is of this property: a permission on one listing opens no other. */
export async function stayOf(
  ctx: ActorCtx,
  i: { propertyId: string; bookingId: string },
): Promise<StayCheckIn> {
  const deps = await checkInDeps();
  const c = await checkInFor(deps, ctx.tx, ctx.orgId, i.bookingId);
  if (c?.row.propertyId !== i.propertyId)
    throw new HttpProblem(404, "not_found", "Reservation not found in this property");
  return c;
}

export async function letGuestIn(
  ctx: ActorCtx,
  i: { propertyId: string; bookingId: string; yes: boolean },
): Promise<void> {
  await stayOf(ctx, i);
  const deps = await checkInDeps();
  await asProblem(() => letIn(deps, ctx.tx, ctx.orgId, i.bookingId, i.yes, ctx.userId));
}

export async function markReported(
  ctx: ActorCtx,
  i: { stays: ReadonlyArray<{ bookingId: string; fingerprint?: string }>; number?: number | null },
): Promise<string[]> {
  const deps = await checkInDeps();
  return asProblem(() =>
    markSent(deps, ctx.tx, ctx.orgId, {
      stays: i.stays,
      number: i.number ?? null,
      userId: ctx.userId,
    }),
  );
}

export async function unmarkReported(
  ctx: ActorCtx,
  i: { propertyId: string; bookingId: string },
): Promise<void> {
  await stayOf(ctx, i);
  const deps = await checkInDeps();
  await asProblem(() => unmarkSent(deps, ctx.tx, ctx.orgId, i.bookingId));
}

/** The file of one unit; making it changes nothing, sending it is the host's own step. */
export async function reportFile(ctx: ActorCtx, key: string) {
  const deps = await checkInDeps();
  return asProblem(() => registrationFile(deps, ctx.tx, ctx.orgId, key));
}

// ---- one stay --------------------------------------------------------------------------------

export interface CheckInPanel extends DeskStay {
  /** The moment it was loaded, so that "yesterday" is the same on the server and in the browser. */
  now: string;
  completedAt: string | null;
  preferences: string | null;
  /** The team opened the door without the rest. */
  released: boolean;
  people: Array<{ name: string; complete: boolean }>;
  agreement: { signedAt: string; current: boolean } | null;
  authority: Authority | null;
  filing: Omit<DeskFiling, "ask" | "linkSentAt" | "missing"> | null;
}

/** Everything about one check-in but the answers, for the page of the reservation. */
export async function checkInPanel(ctx: ActorCtx, bookingId: string): Promise<CheckInPanel | null> {
  const deps = await checkInDeps();
  const c = await checkInFor(deps, ctx.tx, ctx.orgId, bookingId);
  if (!c || c.row.status === "cancelled") return null;
  const reader = await readerOf(ctx, deps);
  const { row, view } = c;
  const { filing } = view;
  return {
    ...deskStay(c, reader),
    now: deps.clock.now().toString(),
    completedAt: row.completedAt,
    preferences: row.preferences,
    released: row.releasedAt !== null,
    people: view.people.map((p, i) => ({
      name: personName(p.person, i + 1, reader.t),
      complete: p.problems.length === 0,
    })),
    agreement: row.agreement && {
      signedAt: row.agreement.signedAt,
      current: !view.signedBefore,
    },
    authority: view.authority,
    filing:
      filing === null || filing.state === "nobody"
        ? null
        : {
            bookingId,
            propertyId: row.propertyId,
            propertyTitle: row.propertyTitle,
            guestName: row.guestName,
            arrivalDate: view.stay.arrivalDate,
            timezone: row.stay.timezone,
            state: filing.state,
            from: filing.window?.from ?? null,
            due: filing.window?.due ?? null,
            people: filing.people,
            fingerprint: filing.fingerprint,
            inFile: false,
            byHand: false,
            sent: row.filing && {
              at: row.filing.at,
              by: row.filing.byName,
              number: row.filing.number,
            },
          },
  };
}
