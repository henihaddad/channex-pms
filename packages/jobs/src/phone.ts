import { createHash } from "node:crypto";
import {
  dayIn,
  NEW_PHONE,
  quietUntil,
  wantsRing,
  type Clock,
  type Crypto,
  type DomainEvent,
  type PhoneSetting,
  type PushMessage,
  type PushOutcome,
  type PushSender,
  type PushSubscriptionKeys,
  type RevisionDiff,
  type RingKind,
} from "@pms/core";
import {
  asSystem,
  DrizzleBriefRepository,
  DrizzleMessagingRepository,
  DrizzlePhoneRepository,
  forgetRings,
  orgsWithPhones,
  rawRows,
  rightsOf,
  sql,
  withoutTenant,
  type Db,
  type DueRing,
  type PhonePerson,
  type Rights,
  type RingWhy,
  type Tx,
} from "@pms/db";
import {
  cleanerPhoneText,
  phoneText,
  type Logger,
  type PhoneNews,
  type PhoneStay,
  type PhoneText,
} from "@pms/runtime";

export interface PhoneDeps {
  db: Db;
  clock: Clock;
  crypto: Crypto;
  log: Logger;
  push: PushSender;
  appUrl: string;
}
type Facts = Pick<PhoneDeps, "clock" | "crypto">;

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** More than this at once is one sentence with numbers in it. */
const AT_ONCE = 3;
/** The autopilot has the first word; what it has not read after this rings anyway. */
const AUTOPILOT_MS = 3 * MINUTE;
/** Somebody who writes three short messages in a row rings once. */
const AGAIN_MS = 2 * MINUTE;
/** A push service that does not answer is asked again this often, each time a little later. */
const TRIES = 5;
/** Nobody wants to be told tomorrow evening, by a phone that was off, what was new today. */
const WORTH_SECONDS = 24 * 3_600;
const BRIEF_WORTH_SECONDS = 6 * 3_600;

const later = (iso: string, ms: number): string => new Date(Date.parse(iso) + ms).toISOString();

// ---- what may ring ----------------------------------------------------------------------------

type BookingNews = "booked" | "cancelled" | "dates" | "price";

/** What a revision means to somebody who is not looking: most mean nothing. */
function newsOf(diff: RevisionDiff): BookingNews | null {
  const to = diff.statusChanged?.to;
  if (diff.first) return to === "cancelled" ? null : "booked";
  if (to === "cancelled") return "cancelled";
  if (diff.datesChanged) return "dates";
  return diff.amountChanged ? "price" : null;
}

/** The channel writes its times without a zone; they are UTC. */
const utc = (time: string): number =>
  Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/.test(time) ? time : `${time.replace(" ", "T")}Z`);

/**
 * Consumer of booking.revision_applied (RING-1): a booking came in, moved or went. Nobody is told
 * what they did themselves, and a calendar that is brought in with a year of bookings in it is
 * no news.
 */
export async function tellOfBooking(
  deps: Facts & Pick<PhoneDeps, "db">,
  event: DomainEvent,
): Promise<number> {
  const p = event.payload as {
    propertyId?: string;
    bookingId?: string;
    revisionId?: string;
    diff?: RevisionDiff;
    by?: string | null;
  };
  const what = p.diff ? newsOf(p.diff) : null;
  if (!what || !p.bookingId || !p.propertyId) return 0;
  const { bookingId, propertyId } = p;
  return asSystem(deps.db, event.orgId, async (tx) => {
    const repo = new DrizzlePhoneRepository(tx, event.orgId, deps.crypto);
    const people = (await repo.people()).filter((x) => x.kind === "user" && x.id !== p.by);
    if (people.length === 0) return 0;
    const nowIso = deps.clock.now().toString();
    const [rev] = await rawRows<{ at: string }>(
      tx,
      sql`select inserted_at as at from booking_revision where channex_revision_id = ${p.revisionId ?? ""}`,
    );
    const said = rev ? utc(rev.at) : Date.parse(nowIso);
    if (said < Date.parse(nowIso) - DAY) return 0;
    return repo.queue(
      people
        .filter((x) => said >= Date.parse(x.since))
        .map((person) => ({
          person,
          kind: what === "booked" ? "booking" : "change",
          key: `booking:${bookingId}:${p.revisionId ?? event.dedupeKey}`,
          propertyId,
          path: `/reservations/${bookingId}`,
          facts: {
            bookingId,
            what,
            ...(what === "dates" ? { was: p.diff?.datesChanged?.from } : {}),
          },
          dueAt: nowIso,
        })),
    );
  });
}

/**
 * The guests who wait (RING-2). A conversation that is somebody's rings for them alone. Whether a
 * message still needs a person is asked when it rings, not here.
 */
async function tellOfMessages(deps: Facts, tx: Tx, orgId: string): Promise<number> {
  const repo = new DrizzlePhoneRepository(tx, orgId, deps.crypto);
  const people = (await repo.people()).filter((p) => p.kind === "user");
  if (people.length === 0) return 0;
  const nowIso = deps.clock.now().toString();
  const since = later(nowIso, -DAY);
  const waiting = [
    ...(await repo.untold(since)).map((m) => ({
      ...m,
      key: `message:${m.messageId}`,
      facts: { threadId: m.threadId, messageId: m.messageId },
    })),
    ...(await repo.untoldRequests(since)).map((r) => ({
      ...r,
      key: `request:${r.requestId}`,
      facts: { requestId: r.requestId },
    })),
  ];
  return repo.queue(
    waiting.flatMap((m) =>
      people
        .filter((p) => m.at >= p.since && (m.assigneeId === null || m.assigneeId === p.id))
        .map((person) => ({
          person,
          kind: "message" as const,
          key: m.key,
          propertyId: m.propertyId,
          path: m.threadId ? threadPath(m.threadId) : "/reservations/requests",
          facts: m.facts,
          dueAt: nowIso,
        })),
    ),
  );
}

const threadPath = (threadId: string): string => `/inbox?view=all&thread=${threadId}`;

/** Beside the mail (spec 09 §9.12), for whoever has a phone that rings; the same words. */
export async function ringNotice(
  deps: Facts,
  tx: Tx,
  orgId: string,
  person: PhonePerson,
  notice: {
    key: string;
    propertyId: string | null;
    path: string;
    mail: { template: string; params: Record<string, string> };
  },
): Promise<number> {
  const repo = new DrizzlePhoneRepository(tx, orgId, deps.crypto);
  if (!(await repo.people()).some((p) => p.id === person.id)) return 0;
  return repo.queue([
    {
      person,
      kind: "notice",
      key: notice.key,
      propertyId: notice.propertyId,
      path: notice.path,
      facts: { mail: notice.mail },
      dueAt: deps.clock.now().toString(),
    },
  ]);
}

// ---- whether it does, and what it says --------------------------------------------------------------

type Verdict =
  | { drop: RingWhy }
  | { wait: string; why: RingWhy | null }
  /** `now`: quiet hours do not hold it back. */
  | { say: PhoneNews; home: string | null; now: boolean };

interface Listener {
  id: string;
  /** When the quiet hours that are on now end. */
  quiet: string | null;
  setting: PhoneSetting;
  may: (permission: Parameters<Rights>[1], propertyId: string | null) => boolean;
  nowIso: string;
}

async function onBooking(
  repo: DrizzlePhoneRepository,
  ring: DueRing,
  who: Listener,
): Promise<Verdict> {
  const f = ring.facts as {
    bookingId: string;
    what: BookingNews;
    was?: { arrival: string; departure: string } | null;
  };
  if (!who.may("booking:read", ring.propertyId)) return { drop: "gone" };
  const stay = await repo.stay(f.bookingId);
  // it went, or came back, since: that rings on its own
  if (!stay || stay.cancelled !== (f.what === "cancelled")) return { drop: "newer" };
  const facts: PhoneStay = {
    ...stay,
    guest: who.setting.names && stay.guest !== "" ? stay.guest : null,
    totalMinor: who.may("folio:read", ring.propertyId) ? stay.totalMinor : null,
  };
  return {
    say:
      f.what === "dates"
        ? { kind: "dates", stay: facts, was: f.was ?? null }
        : { kind: f.what, stay: facts },
    home: stay.home,
    // somebody who books for tonight stands at the door before the quiet hours are over
    now: f.what === "booked" && stay.arrival <= dayIn(who.nowIso, stay.timezone),
  };
}

async function onMessage(
  repo: DrizzlePhoneRepository,
  ring: DueRing,
  who: Listener,
): Promise<Verdict> {
  const f = ring.facts as { threadId: string; messageId: string };
  if (!who.may("message:read", ring.propertyId)) return { drop: "gone" };
  const m = await repo.message(f.threadId, f.messageId);
  if (!m) return { drop: "gone" };
  if (m.assigneeId !== null && m.assigneeId !== who.id) return { drop: "assigned" };
  // it answered, closed a "Thanks", or is about to answer: nobody is needed
  if (m.decision === "sent" || m.decision === "closed") return { drop: "autopilot" };
  if (!m.newest) return { drop: "newer" };
  if (
    m.answered ||
    !m.open ||
    (m.decision !== null && !["waiting", "held", "ready"].includes(m.decision))
  )
    return { drop: "answered" };
  if (m.decision === "waiting")
    return { wait: later(m.sendAfter ?? who.nowIso, MINUTE), why: "autopilot" };
  const readBy = later(m.at, AUTOPILOT_MS);
  if (
    m.decision === null &&
    who.nowIso < readBy &&
    (await repo.autopilotReads(ring.propertyId ?? ""))
  )
    return { wait: later(who.nowIso, 20_000), why: "autopilot" };
  const today = dayIn(who.nowIso, m.timezone);
  return {
    say: {
      kind: "message",
      home: m.home,
      guest: who.setting.names ? m.guest : null,
      text: who.setting.names ? m.text : null,
      ready: m.decision === "ready",
    },
    home: m.home,
    // a guest who stands in front of the door, or in the kitchen under water
    now: m.arrival !== null && m.departure !== null && m.arrival <= today && today <= m.departure,
  };
}

/** Somebody asks to book: Airbnb waits a day for the answer, and counts it against the host. */
async function onRequest(
  deps: Facts,
  tx: Tx,
  orgId: string,
  ring: DueRing,
  who: Listener,
): Promise<Verdict> {
  const { requestId } = ring.facts as { requestId: string };
  if (!who.may("booking:read", ring.propertyId)) return { drop: "gone" };
  const r = await new DrizzleMessagingRepository(tx, orgId, deps.crypto).request(requestId);
  if (!r) return { drop: "gone" };
  const { checkIn, checkOut } = r.details;
  if (r.state !== "open" || !checkIn || !checkOut) return { drop: "answered" };
  const [home] = await rawRows<{ timezone: string }>(
    tx,
    sql`select timezone from property where id = ${r.propertyId}`,
  );
  return {
    say: {
      kind: "request",
      change: r.kind === "alteration_request",
      stay: {
        home: r.propertyTitle,
        guest: who.setting.names ? r.guestName : null,
        arrival: checkIn,
        departure: checkOut,
      },
      until: r.respondBy
        ? { at: r.respondBy, timezone: home?.timezone ?? who.setting.timezone }
        : null,
    },
    home: r.propertyTitle,
    // one that would lapse in the night is worth waking up for
    now:
      who.quiet !== null &&
      r.respondBy !== null &&
      Date.parse(r.respondBy) < Date.parse(later(who.quiet, 60 * MINUTE)),
  };
}

function onNotice(ring: DueRing): Verdict {
  const { mail } = ring.facts as { mail: { template: string; params: Record<string, string> } };
  return {
    say: { kind: "notice", mail },
    home: mail.params.property ?? null,
    // its hour was chosen, and a leak does not wait for the morning
    now: mail.template === "morning_brief" || mail.params.urgency === "urgent",
  };
}

interface Call {
  /** The rings it answers for. */
  rings: DueRing[];
  phones: { deviceId: string; to: PushSubscriptionKeys }[];
  message: PushMessage;
}

/** What a notice is about: one conversation or one stay, whatever happens there, else itself. */
const NAMES_A_THING = /[0-9a-f]{8}-[0-9a-f]{4}-/;
const pageOf = (ring: DueRing): string => (NAMES_A_THING.test(ring.path) ? ring.path : ring.key);

/** The topic a push service knows a page by: 32 characters that say nothing (RFC 8030 §5.4). */
const topicOf = (page: string): string =>
  createHash("sha256").update(page).digest("base64url").slice(0, 32);

/** Both kinds of phones read it: Safari by itself, the others through our service worker. */
function messageFor(
  text: PhoneText,
  { page, path }: { page: string; path: string },
  appUrl: string,
  { badge, ttlSeconds }: { badge?: number | undefined; ttlSeconds: number },
): PushMessage {
  return {
    body: JSON.stringify({
      web_push: 8030,
      notification: {
        title: text.title,
        body: text.body,
        lang: text.lang,
        dir: text.dir,
        navigate: `${appUrl}${path}`,
        tag: topicOf(page),
        ...(badge === undefined ? {} : { app_badge: String(badge) }),
      },
    }),
    topic: topicOf(page),
    ttlSeconds,
  };
}

const KINDS: Record<RingKind, "booked" | "changed" | "waiting" | "notices"> = {
  booking: "booked",
  change: "changed",
  message: "waiting",
  notice: "notices",
};

/** Goes through what is due, person by person: what rings, what waits, and what nobody needs. */
async function decideRings(
  deps: PhoneDeps,
  tx: Tx,
  orgId: string,
): Promise<{ calls: Call[]; dropped: number }> {
  const nowIso = deps.clock.now().toString();
  const repo = new DrizzlePhoneRepository(tx, orgId, deps.crypto);
  const due = await repo.take(nowIso);
  const out = { calls: [] as Call[], dropped: 0 };
  if (due.length === 0) return out;
  const people = [...new Set(due.map((d) => d.personId))];
  const readers = await repo.readers(people, nowIso);
  const phones = await repo.subscriptions(people);
  const settings = await repo.settings(people);
  const rights = await rightsOf(tx, orgId, people, nowIso);
  const homes = await new DrizzleBriefRepository(tx, orgId).clockOfHomes();
  const drop = async (rings: readonly DueRing[], why: RingWhy): Promise<void> => {
    out.dropped += rings.length;
    await repo.settle(
      rings.map((r) => r.id),
      "dropped",
      nowIso,
      why,
    );
  };
  for (const id of people) {
    // the newest first: it speaks for older ones about the same page
    const mine = due
      .filter((d) => d.personId === id)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
    const reader = readers.get(id);
    const own = phones.get(id) ?? [];
    if (!reader || own.length === 0) {
      await drop(mine, reader ? "nowhere" : "gone");
      continue;
    }
    const setting = settings.get(id) ?? { ...NEW_PHONE, timezone: homes };
    const quiet = quietUntil(setting, nowIso);
    const who: Listener = {
      id,
      quiet,
      setting,
      may: (permission, propertyId) => rights(id, permission, propertyId),
      nowIso,
    };
    const last = await repo.lastRings(id, later(nowIso, -AGAIN_MS));
    const say = new Map<string, { ring: DueRing; news: PhoneNews; home: string | null }>();
    for (const ring of mine) {
      const page = pageOf(ring);
      if (say.has(page)) {
        await drop([ring], "newer");
        continue;
      }
      if (reader.kind === "user" && !wantsRing(who.setting, ring.kind)) {
        await drop([ring], "off");
        continue;
      }
      const v: Verdict =
        ring.kind === "notice"
          ? onNotice(ring)
          : ring.kind !== "message"
            ? await onBooking(repo, ring, who)
            : "requestId" in ring.facts
              ? await onRequest(deps, tx, orgId, ring, who)
              : await onMessage(repo, ring, who);
      const before = page === ring.path ? last.get(page) : undefined;
      if ("drop" in v) await drop([ring], v.drop);
      else if ("wait" in v) await repo.postpone([ring.id], v.wait, v.why);
      else if (quiet !== null && !v.now) await repo.postpone([ring.id], quiet, "quiet");
      else if (before) await repo.postpone([ring.id], later(before, AGAIN_MS), null);
      else say.set(page, { ring, news: v.say, home: v.home });
    }
    if (say.size === 0) continue;

    // how many guests wait, on the icon of the app
    const badge =
      reader.kind === "user" && who.may("message:read", null)
        ? (await new DrizzleMessagingRepository(tx, orgId, deps.crypto).counts(id, nowIso))
            .needsReply
        : undefined;
    // somebody without an account goes to their own page
    const link = reader.token === null ? null : `/clean/${reader.token}`;
    const call = (
      page: string,
      path: string,
      rings: DueRing[],
      text: PhoneText,
      ttlSeconds = WORTH_SECONDS,
    ): Call => ({
      rings,
      phones: own,
      message: messageFor(text, { page, path: link ?? path }, deps.appUrl, { badge, ttlSeconds }),
    });
    if (say.size <= AT_ONCE) {
      // the newest last, so that it lies on top
      for (const [page, { ring, news }] of [...say].reverse())
        out.calls.push(
          call(
            page,
            ring.path,
            [ring],
            phoneText(news, reader.language, deps.appUrl),
            news.kind === "notice" && news.mail.template === "morning_brief"
              ? BRIEF_WORTH_SECONDS
              : WORTH_SECONDS,
          ),
        );
      continue;
    }
    const all = [...say.values()];
    const counts: Extract<PhoneNews, { kind: "several" }>["counts"] = {};
    for (const { ring, news } of all) {
      const as = news.kind === "cancelled" ? "cancelled" : KINDS[ring.kind];
      counts[as] = (counts[as] ?? 0) + 1;
    }
    out.calls.push(
      call(
        "several",
        all.every(({ ring }) => ring.kind === "message") ? "/inbox" : "/",
        all.map(({ ring }) => ring),
        link === null
          ? phoneText(
              {
                kind: "several",
                counts,
                homes: [...new Set(all.flatMap(({ home }) => (home ? [home] : [])))],
              },
              reader.language,
              deps.appUrl,
            )
          : cleanerPhoneText(all.length, reader.language),
      ),
    );
  }
  return out;
}

/** Sends to every phone of one person; one that took it is enough. */
async function ring(deps: PhoneDeps, call: Call): Promise<PushOutcome[]> {
  return Promise.all(call.phones.map((p) => deps.push.send(p.to, call.message)));
}

/**
 * Every minute, and at once after something happened (RING-1..8): looks at the guests who wait,
 * asks of everything that is due whether it still needs somebody, and rings. Nothing is sent
 * while a transaction is open.
 */
export async function ringPhones(
  deps: PhoneDeps,
  only?: string,
): Promise<{ rung: number; dropped: number }> {
  const total = { rung: 0, dropped: 0 };
  const orgs = only ? [only] : await withoutTenant(deps.db, orgsWithPhones);
  for (const orgId of orgs) {
    try {
      await asSystem(deps.db, orgId, (tx) => tellOfMessages(deps, tx, orgId));
      const { calls, dropped } = await asSystem(deps.db, orgId, (tx) =>
        decideRings(deps, tx, orgId),
      );
      total.dropped += dropped;
      for (const call of calls) {
        const answers = await ring(deps, call);
        const with_ = (o: PushOutcome) =>
          call.phones.filter((_, i) => answers[i] === o).map((p) => p.deviceId);
        await asSystem(deps.db, orgId, async (tx) => {
          const repo = new DrizzlePhoneRepository(tx, orgId, deps.crypto);
          const nowIso = deps.clock.now().toString();
          const ids = call.rings.map((r) => r.id);
          await repo.heard(with_("sent"), with_("gone"), nowIso);
          if (answers.includes("sent")) {
            total.rung++;
            await repo.settle(ids, "rung", nowIso);
          } else if (answers.includes("later") && call.rings.every((r) => r.tries < TRIES)) {
            const tries = Math.max(...call.rings.map((r) => r.tries));
            await repo.postpone(ids, later(nowIso, 2 * tries * MINUTE), null, { counts: true });
          } else {
            total.dropped += ids.length;
            await repo.settle(ids, "dropped", nowIso, "nowhere");
          }
        });
      }
    } catch (err) {
      // one house in disorder does not silence the others; what was claimed comes back by itself
      deps.log.error({ err, orgId }, "phone.ring.failed");
    }
  }
  return total;
}

/** "Try it": rings one phone at once, whatever the hour, and says what became of it. */
export async function ringOnce(
  deps: Omit<PhoneDeps, "db" | "log">,
  tx: Tx,
  orgId: string,
  person: PhonePerson,
  deviceId: string,
): Promise<PushOutcome | null> {
  const repo = new DrizzlePhoneRepository(tx, orgId, deps.crypto);
  const nowIso = deps.clock.now().toString();
  const device = (await repo.devices(person.id)).find((d) => d.id === deviceId);
  const to = (await repo.subscriptions([person.id]))
    .get(person.id)
    ?.find((p) => p.deviceId === deviceId)?.to;
  const reader = (await repo.readers([person.id], nowIso)).get(person.id);
  if (!device || !to || !reader) return null;
  const outcome = await deps.push.send(
    to,
    messageFor(
      reader.kind === "cleaner"
        ? cleanerPhoneText(null, reader.language)
        : phoneText({ kind: "test", label: device.label }, reader.language, deps.appUrl),
      { page: "test", path: reader.token === null ? "/phone" : `/clean/${reader.token}` },
      deps.appUrl,
      { ttlSeconds: 60 },
    ),
  );
  await repo.heard(
    outcome === "sent" ? [deviceId] : [],
    outcome === "gone" ? [deviceId] : [],
    nowIso,
  );
  return outcome;
}

/** Spec 13 §13.4: what rang is remembered for a month, so that somebody can look up why. */
export async function forgetOldRings(deps: Pick<PhoneDeps, "db" | "clock">): Promise<number> {
  const before = later(deps.clock.now().toString(), -30 * DAY);
  let gone = 0;
  const orgs = await withoutTenant(deps.db, (tx) =>
    rawRows<{ id: string }>(
      tx,
      sql`select org_id as id from phone_notice where created_at < ${before}
          union select org_id from push_device where silent_since < ${before}`,
    ),
  );
  for (const o of orgs) gone += await asSystem(deps.db, o.id, (tx) => forgetRings(tx, before));
  return gone;
}
