import {
  CODE_FIELDS,
  givenName,
  Id,
  isNeeded,
  localToInstant,
  messageStep,
  momentOf,
  ruleApplies,
  runKey,
  writtenByMail,
  writtenFor,
  type AutomationRule,
  type JourneyTalk,
  type LocalDate,
  type Opens,
  type TemplateContext,
} from "@pms/core";
import {
  chunks,
  DrizzleAccessRepository,
  DrizzleJourneyRepository,
  DrizzleMessagingRepository,
  isoAt,
  rawRows,
  schema,
  sql,
  uuids,
  wayInNote,
  type AutomaticMessage,
  type StayToWrite,
  type Tx,
} from "@pms/db";
import type { WebContainer } from "../container";

/**
 * What the usual messages have written to guests since they were switched on (spec 09 §9.5): the
 * same moments and the same words as from the worker, but written down at once and sent to nobody.
 */

const ZONE = "Europe/Lisbon";
/** The host switched them on so many days ago; the page counts thirty. */
const ON_SINCE_DAYS = 32;
/** Guests book this far ahead: whoever booked since then was thanked. */
const BOOKED_AHEAD_DAYS = 400;

/** Whom a message goes to, beside what the stay says. */
interface Reader {
  bookingId: string;
  remote: string;
  guestId: string | null;
  name: string | null;
  surname: string | null;
  language: string | null;
  mail: boolean;
  totalMinor: number;
  /** Their conversation, where there is one, and that a person has to answer in it. */
  threadId: string | null;
  quietSince: string | null;
}
interface Code {
  id: string;
  code: string;
  opens: Opens;
  room: string | null;
  validFrom: string;
  validTo: string;
  since: string;
}
interface Sent {
  rule: AutomaticMessage;
  stay: StayToWrite;
  plannedMs: number;
  ms: number;
}

const iso = (ms: number): string => new Date(ms).toISOString();
const NOTHING_SAID: JourneyTalk = {
  ...{ questionOpen: false, hadProblem: false },
  ...{ friendlyToday: 0, friendlyInStay: 0 },
};

/** Switches the messages on and writes down what they have sent; answers how many that were. */
export async function seedAutomatic(
  c: Pick<WebContainer, "crypto">,
  tx: Tx,
  { orgId, today, nowMs }: { orgId: string; today: LocalDate; nowMs: number },
): Promise<number> {
  const journey = new DrizzleJourneyRepository(tx, orgId, c.crypto);
  const day = today.minusDays(ON_SINCE_DAYS).toString();
  const since = iso(localToInstant(day, "09:40", ZONE));
  for (const m of await journey.messages()) await journey.setEnabled(m.id, true, since);
  const rules = await journey.messages();

  const around = { behind: ON_SINCE_DAYS, ahead: BOOKED_AHEAD_DAYS, ready: null };
  const stays = await journey.stays({ nowIso: iso(nowMs), ...around });
  const readers = await readersOf(c, tx, stays);
  const codes = await codesOf(c, tx, stays);
  const sent = stays.flatMap((stay) => {
    const reader = readers.get(stay.bookingId);
    if (!reader || (writtenByMail(stay.provider) && !reader.mail)) return [];
    return rules.flatMap((rule) => sentTo(rule, withCode(stay, codes), reader, nowMs));
  });
  await writeDown(c, tx, orgId, sent, { readers, codes });
  return sent.length;
}

/** Whoever has left had a code too, although it opens nothing any more. */
function withCode(stay: StayToWrite, codes: ReadonlyMap<string, readonly Code[]>): StayToWrite {
  const [first] = codes.get(stay.bookingId) ?? [];
  if (!first || typeof stay.wayIn !== "string") return stay;
  return { ...stay, wayIn: { id: first.id, validFrom: first.validFrom, since: first.since } };
}

/** The minute a message left in, if it has: its moment, or the first considerate one after it. */
function sentTo(rule: AutomaticMessage, stay: StayToWrite, reader: Reader, nowMs: number): Sent[] {
  if (!ruleApplies(rule, stay)) return [];
  const moment = momentOf(rule, stay);
  if (typeof moment === "string") return [];
  const step = (ms: number) =>
    messageStep({ rule, stay, nowMs: ms, talk: NOTHING_SAID, stopped: false, missing: [] });
  const first = step(moment.atMs);
  const ms = first.do === "wait" ? first.atMs : moment.atMs;
  if (ms > nowMs || step(ms).do !== "send") return [];
  // a friendly word waits while somebody waits for an answer: the worker sees to these
  const quiet = reader.quietSince !== null && ms > Date.parse(reader.quietSince);
  return quiet && !isNeeded(rule) ? [] : [{ rule, stay, plannedMs: moment.plannedMs, ms }];
}

async function readersOf(
  c: Pick<WebContainer, "crypto">,
  tx: Tx,
  stays: readonly StayToWrite[],
): Promise<Map<string, Reader>> {
  const rows = await rawRows<Omit<Reader, "totalMinor"> & { totalMinor: string }>(
    tx,
    sql`select b.id as "bookingId", b.channex_booking_id as remote, b.guest_id as "guestId", g.name_enc as name, g.surname_enc as surname, g.language,
          g.email_enc is not null as mail, b.total_amount_minor as "totalMinor", t.id as "threadId",
          case when t.unread_count > 0 or t.triage ->> 'mood' = 'upset' or t.triage -> 'asks' @> '[{"kind":"problem"}]' then ${isoAt(sql`t.last_inbound_at`)} end as "quietSince"
        from booking b join guest g on g.id = b.guest_id
        left join lateral (select id, unread_count, triage, last_inbound_at from message_thread where booking_id = b.id order by created_at limit 1) t on true
        where b.id = any(${uuids(stays.map((s) => s.bookingId))}) and g.erased_at is null`,
  );
  const open = async (sealed: string | null) => (sealed ? c.crypto.open(sealed) : null);
  const readers = rows.map(async (r) => ({
    ...{ ...r, totalMinor: Number(r.totalMinor) },
    ...{ name: await open(r.name), surname: await open(r.surname) },
  }));
  return new Map((await Promise.all(readers)).map((r) => [r.bookingId, r]));
}

/** Every code these guests have had, the one of the front door first. */
async function codesOf(
  c: Pick<WebContainer, "crypto">,
  tx: Tx,
  stays: readonly StayToWrite[],
): Promise<Map<string, Code[]>> {
  const rows = await rawRows<Code & { bookingId: string }>(
    tx,
    sql`select ac.booking_id as "bookingId", ac.id, ac.value_enc as code, ac.opens, u.name as room, ${isoAt(sql`ac.valid_from`)} as "validFrom",
          ${isoAt(sql`ac.valid_to`)} as "validTo", ${isoAt(sql`greatest(ac.issued_at, ac.set_at)`)} as since
        from access_credential ac left join unit u on u.id = ac.unit_id
        where ac.booking_id = any(${uuids(stays.map((s) => s.bookingId))}) and ac.revoked_at is null
        order by ac.unit_id is not null, u.name, ac.id`,
  );
  const codes = new Map<string, Code[]>();
  for (const { bookingId, ...r } of rows)
    codes.set(bookingId, [
      ...(codes.get(bookingId) ?? []),
      { ...r, code: await c.crypto.open(r.code) },
    ]);
  return codes;
}

/** What a message can say of a place, in one language: asked once, however many guests read it. */
function placesIn(
  c: Pick<WebContainer, "crypto">,
  tx: Tx,
  orgId: string,
): (propertyId: string, language: string | null) => Promise<TemplateContext> {
  const messaging = new DrizzleMessagingRepository(tx, orgId, c.crypto);
  const known = new Map<string, TemplateContext>();
  return async (propertyId, language) => {
    const key = `${propertyId}:${language ?? ""}`;
    const kept = known.get(key);
    if (kept) return kept;
    const place = await messaging.placeContext(propertyId, language);
    const howTo = (await wayInNote(tx, propertyId, [], language))?.text;
    const unit = { ...place.unit, ...(howTo ? { access_instructions: howTo } : {}) };
    known.set(key, { ...place, unit });
    return { ...place, unit };
  };
}

const contextOf = (
  place: TemplateContext,
  stay: StayToWrite,
  r: Reader,
  codes: readonly Code[],
): TemplateContext => ({
  ...place,
  guest: {
    first_name: givenName(r.name, r.surname) ?? "",
    ...(r.language ? { language: r.language } : {}),
  },
  booking: {
    ...{ arrival: stay.arrivalDate, departure: stay.departureDate, reference: r.remote },
    nights: Math.round(
      (Date.parse(stay.departureDate) - Date.parse(stay.arrivalDate)) / 86_400_000,
    ),
    total: { minor: r.totalMinor, currency: "EUR" },
  },
  ...(codes.length > 0
    ? { access: { codes, valid_from: codes[0]!.validFrom, valid_to: codes[0]!.validTo } }
    : { unneeded: CODE_FIELDS }),
});

async function writeDown(
  c: Pick<WebContainer, "crypto">,
  tx: Tx,
  orgId: string,
  sent: readonly Sent[],
  {
    readers,
    codes,
  }: { readers: ReadonlyMap<string, Reader>; codes: ReadonlyMap<string, readonly Code[]> },
): Promise<void> {
  const inOrder = [...sent].sort((a, b) => a.ms - b.ms);
  const threads = await openThreads(c, tx, orgId, inOrder, readers);
  const placeIn = placesIn(c, tx, orgId);
  const written: Array<Sent & { id: string; threadId: string; bodyEnc: string }> = [];
  for (const m of inOrder) {
    const reader = readers.get(m.stay.bookingId)!;
    const place = await placeIn(m.stay.propertyId, reader.language);
    const { text } = writtenFor(
      m.rule as AutomationRule,
      contextOf(place, m.stay, reader, codes.get(m.stay.bookingId) ?? []),
    );
    const threadId = threads.get(m.stay.bookingId)!;
    written.push({ ...m, id: Id.next(), threadId, bodyEnc: await c.crypto.seal(text) });
  }
  for (const some of chunks(written)) {
    await tx.insert(schema.message).values(
      some.map(({ id, threadId, bodyEnc, rule, ms }) => ({
        ...{ id, orgId, threadId, bodyEnc, kind: "guest_message", direction: "outbound" },
        ...{ authorType: "automation", deliveryState: "sent", sentAt: iso(ms), createdAt: iso(ms) },
        ...{ automationRuleId: rule.id, automationRuleVersion: rule.version },
        automationRuleName: rule.name,
      })),
    );
    await tx.insert(schema.automationRun).values(
      some.map(({ id, threadId, rule, stay, plannedMs, ms }) => ({
        ...{ id: Id.next(), orgId, ruleId: rule.id, ruleVersion: rule.version, state: "sent" },
        ...{ propertyId: stay.propertyId, bookingId: stay.bookingId, threadId, messageId: id },
        ...{ dedupeKey: runKey(rule, stay), scheduledFor: iso(plannedMs), executedAt: iso(ms) },
      })),
    );
  }
  await tx.execute(
    sql`update message_thread t set last_message_at = greatest(coalesce(t.last_message_at, m.at), m.at)
        from (select thread_id, max(sent_at) as at from message where org_id = ${orgId} and author_type = 'automation' group by thread_id) m where t.id = m.thread_id`,
  );
  const told = inOrder.filter((m) => m.rule.trigger === "access_window");
  await new DrizzleAccessRepository(tx, orgId, c.crypto).markTold(
    ...told.map((m) => m.stay.bookingId),
  );
}

/** The conversation of everybody who was written to: the one they have, or a new one. */
async function openThreads(
  c: Pick<WebContainer, "crypto">,
  tx: Tx,
  orgId: string,
  sent: readonly Sent[],
  readers: ReadonlyMap<string, Reader>,
): Promise<Map<string, string>> {
  const threads = new Map<string, string>();
  const fresh: Array<typeof schema.messageThread.$inferInsert> = [];
  for (const { stay, ms } of sent) {
    if (threads.has(stay.bookingId)) continue;
    const r = readers.get(stay.bookingId)!;
    const id = r.threadId ?? Id.next();
    threads.set(stay.bookingId, id);
    if (r.threadId !== null) continue;
    const name = [r.name, r.surname].filter(Boolean).join(" ");
    fresh.push({
      ...{ id, orgId, propertyId: stay.propertyId, providerThreadId: `booking:${r.remote}` },
      ...{ provider: stay.provider, bookingId: stay.bookingId, guestId: r.guestId },
      ...{ kind: "booking", state: "open", guestLanguage: r.language },
      guestNameEnc: name ? await c.crypto.seal(name) : null,
      ...{ createdAt: iso(ms), lastMessageAt: iso(ms) },
    });
  }
  for (const some of chunks(fresh)) await tx.insert(schema.messageThread).values(some);
  return threads;
}
