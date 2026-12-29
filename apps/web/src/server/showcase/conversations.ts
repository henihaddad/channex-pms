import {
  FakeClock,
  Id,
  localToInstant,
  READY_MADE,
  type HouseAnswers,
  type LocalDate,
} from "@pms/core";
import { DrizzleJourneyRepository, DrizzleMessagingRepository, sql, uuids, type Tx } from "@pms/db";
import { lookAtConversation } from "@pms/jobs";
import { getTranslations } from "next-intl/server";
import type { WebContainer } from "../container";
import { ASKED_THE_HOUSE, EXCHANGES, THREADS, type ShowcaseThread, type When } from "./data";
import type { SeededStay } from "./history";
import type { PlacedProperty } from "./stays";
import type { Team } from "./team";

const ZONE = "Europe/Lisbon";
const MINUTE = 60_000;

interface Desk {
  orgId: string;
  userId: string;
  today: LocalDate;
  nowMs: number;
  team: Team;
}
type Parts = Pick<WebContainer, "crypto">;
type Message = readonly [ms: number, who: "guest" | "host", words: string];

/** "-1 18:45" is yesterday at that time, a number so many minutes ago. */
const msOf = ({ today, nowMs }: Pick<Desk, "today" | "nowMs">, when: When): number => {
  if (typeof when === "number") return nowMs - when * MINUTE;
  const [days, time] = when.split(" ") as [string, string];
  return localToInstant(today.plusDays(Number(days)).toString(), time, ZONE);
};
const iso = (ms: number): string => new Date(ms).toISOString();

/** Which stay a conversation is about: one of a place, and how good it would be, less is better. */
const ABOUT: Record<ShowcaseThread["stay"], (s: SeededStay) => boolean> = {
  in_house: (s) => s.from < 0 && s.from + s.nights > 0,
  next: (s) => s.from >= 0,
  later: (s) => s.from > 10,
  past: (s) => s.from + s.nights < 0,
  inquiry: () => false,
};

/** Writes messages into the conversation of a stay as its channel hands them on. */
async function say(
  repo: DrizzleMessagingRepository,
  p: PlacedProperty,
  about: { stay: SeededStay | undefined; key: string; name: string; language: string },
  messages: readonly Message[],
): Promise<string> {
  const { stay, key, name, language } = about;
  const { threadId } = await repo.upsertFromProvider(
    p.id,
    {
      ...{ id: key, propertyId: p.id, provider: stay?.otaName ?? "AirBNB" },
      ...(stay ? { bookingId: stay.remoteId } : {}),
      ...{ kind: stay ? "booking" : "inquiry", state: "open", guestName: name },
      ...{ guestLanguage: language, updatedAt: iso(messages.at(-1)![0]) },
      messages: messages.map(([ms, who, body]) => ({
        ...{
          id: Id.next(),
          body,
          sentAt: iso(ms),
          authorType: who === "guest" ? "guest" : "staff",
        },
        direction: who === "guest" ? "inbound" : "outbound",
      })),
    } as Parameters<typeof repo.upsertFromProvider>[1],
    iso(messages.at(-1)![0]),
  );
  return threadId;
}

/** The conversations in the inbox today, and those of whom Sofia has taken care. */
export async function seedThreads(
  c: Parts,
  tx: Tx,
  places: readonly PlacedProperty[],
  stays: readonly SeededStay[],
  desk: Desk,
): Promise<number> {
  const repo = new DrizzleMessagingRepository(tx, desk.orgId, c.crypto);
  const taken = new Set<string>();
  let n = 0;
  for (const t of THREADS) {
    const p = places.find((x) => x.key === t.listing);
    if (!p) continue;
    // somebody who speaks the language of the messages, among the stays nearest to today
    const near = stays
      .filter((s) => s.place === p && s.soldBy !== "direct" && ABOUT[t.stay](s))
      .sort((a, b) => Math.abs(a.from) - Math.abs(b.from))
      .slice(0, 6);
    const s = near.find((x) => x.guest.language === t.language) ?? near[0];
    const [name, surname] = s ? [s.guest.name, s.guest.surname] : (t.guest ?? ["Guest", ""]);
    if (s) taken.add(s.bookingId);
    const threadId = await say(
      repo,
      p,
      {
        ...{ stay: s, key: Id.next(), name: `${name} ${surname}`.trim() },
        language: s?.guest.language ?? t.language,
      },
      t.messages.map(([when, who, words]) => [msOf(desk, when), who, words]),
    );
    n += 1;
    // read up to the last answer: only what came after it is still unread
    const lastHost = t.messages.map((m) => m[1]).lastIndexOf("host");
    const whose = t.whose === "sofia" ? desk.team.sofia : t.whose === "host" ? desk.userId : null;
    await tx.execute(
      sql`update message_thread set unread_count = ${t.messages.length - 1 - lastHost}, assignee_id = ${whose} where id = ${threadId}`,
    );
  }
  n += await askTheHouse(c, tx, repo, places, stays, desk, taken);
  n += await exchanges(tx, repo, stays, desk, taken);
  // the channel does not say who of the house has written
  await tx.execute(
    sql`update message m set author_id = coalesce(t.assignee_id, ${desk.team.sofia}) from message_thread t
        where m.thread_id = t.id and t.org_id = ${desk.orgId} and m.author_type = 'staff' and m.author_id is null`,
  );
  return n;
}

/** What guests have asked and Sofia has answered, spread over the last weeks. */
const LAST_WEEKS = 30;
async function exchanges(
  tx: Tx,
  repo: DrizzleMessagingRepository,
  stays: readonly SeededStay[],
  { today }: Desk,
  taken: Set<string>,
): Promise<number> {
  const threads: string[] = [];
  for (const [i, { language, when, time, words }] of EXCHANGES.entries()) {
    const dayOf = (s: SeededStay) => {
      const [phase, days] = when;
      if (phase === "before") return s.from - days;
      return phase === "there" ? s.from + days : s.from + s.nights + days;
    };
    const aim = -1 - Math.floor((i * (LAST_WEEKS - 2)) / EXCHANGES.length);
    const [s] = stays
      .filter((x) => x.guest.language === language && x.soldBy !== "direct" && !x.absent)
      .filter((x) => x.place.key !== "largo" && !taken.has(x.bookingId))
      .filter((x) => dayOf(x) < 0 && dayOf(x) > -LAST_WEEKS && x.booked > -dayOf(x) * 1_440)
      .filter((x) => when[0] !== "there" || x.nights > when[1])
      .sort((a, b) => Math.abs(dayOf(a) - aim) - Math.abs(dayOf(b) - aim));
    if (!s) continue;
    taken.add(s.bookingId);
    const [first, ...rest] = words;
    let ms = localToInstant(today.plusDays(dayOf(s)).toString(), time, ZONE);
    const messages: Message[] = [[ms, "guest", first]];
    for (const [k, [minutes, text]] of rest.entries()) {
      ms += minutes * MINUTE;
      messages.push([ms, k % 2 === 0 ? "host" : "guest", text.replace("{name}", s.guest.name)]);
    }
    const name = `${s.guest.name} ${s.guest.surname}`;
    threads.push(await say(repo, s.place, { stay: s, key: Id.next(), name, language }, messages));
  }
  // somebody has read them to the end, and nobody waits for a word more
  await tx.execute(
    sql`update message_thread set unread_count = 0, answer_needed = false where id = any(${uuids(threads)})`,
  );
  return threads.length;
}

/** What is the same for every guest of a place: its host has said it once (spec 09 §9.2a). */
const HOUSE_SAYS: Readonly<Record<string, HouseAnswers>> = {
  alfama: { pets: "no", luggage: "yes" },
  belem: { children: "yes", luggage: "yes" },
  cascais: { pets: "no", children: "yes", luggage: "yes" },
  chiado: { pets: "no", children: "no", luggage: "yes" },
  foz: { pets: "no", luggage: "yes" },
  largo: { pets: "no", breakfast: "yes", children: "yes", luggage: "yes" },
  sintra: { pets: "yes", children: "yes", luggage: "yes" },
};

/** The places that answer what stands in their guide by themselves, and for how many days. */
const ANSWERS_ALONE = { places: ["alfama", "cascais", "chiado", "largo"], days: 30, minutes: 3 };

/**
 * What guests of the last weeks asked at night, and what became of it (spec 09 §9.2b): the place
 * answered three minutes later, or left it to somebody and said why. By the code that does it.
 */
async function askTheHouse(
  c: Parts,
  tx: Tx,
  repo: DrizzleMessagingRepository,
  places: readonly PlacedProperty[],
  stays: readonly SeededStay[],
  { orgId, today }: Desk,
  taken: Set<string>,
): Promise<number> {
  const here = places.filter((p) => ANSWERS_ALONE.places.includes(p.key));
  const since = `${today.minusDays(ANSWERS_ALONE.days).toString()}T09:00:00Z`;
  const alone = { on: true, minutes: ANSWERS_ALONE.minutes, hours: null, keep: [], since };
  const says = places.map((p) => [
    p.id,
    {
      ...(HOUSE_SAYS[p.key] ? { house_answers: HOUSE_SAYS[p.key] } : {}),
      ...(here.includes(p) ? { auto_answer: alone } : {}),
    },
  ]);
  await tx.execute(
    sql`update property p set settings = p.settings || says.value
        from jsonb_each(${JSON.stringify(Object.fromEntries(says))}::jsonb) says
        where p.org_id = ${orgId} and p.id = says.key::uuid`,
  );
  const lookAt = (threadId: string, ms: number) =>
    lookAtConversation(
      { tx, orgId, crypto: c.crypto, clock: new FakeClock(iso(ms)) },
      threadId,
      iso(ms),
    );
  const asks = ASKED_THE_HOUSE.flatMap((q) => {
    const p = here.find((x) => x.key === q.listing);
    if (!p) return [];
    const evening = (s: SeededStay) => (q.evening === "first" ? s.from : s.from + s.nights - 1);
    const [s] = stays
      .filter((x) => x.place === p && x.soldBy !== "direct" && !taken.has(x.bookingId))
      .filter((x) => x.guest.language === q.language && !x.absent)
      .filter((x) => evening(x) < 0 && evening(x) > -ANSWERS_ALONE.days)
      .sort((a, b) => evening(b) - evening(a));
    if (!s) return [];
    taken.add(s.bookingId);
    const about = {
      ...{ stay: s, key: Id.next(), language: q.language },
      name: `${s.guest.name} ${s.guest.surname}`,
    };
    const asked = localToInstant(today.plusDays(evening(s)).toString(), q.time, ZONE);
    return [{ q, p, about, asked }];
  });
  // whoever has left since was still there on that evening
  const gone = asks.map(({ about }) => about.stay).filter((s) => s.from + s.nights < 0);
  const standing = (state: "checked_in" | "checked_out") =>
    tx.execute(
      sql`update stay_state set state = ${state} where booking_id = any(${uuids(gone.map((s) => s.bookingId))})`,
    );
  await standing("checked_in");
  for (const { q, p, about, asked } of asks) {
    const threadId = await say(repo, p, about, [[asked, "guest", q.words]]);
    await lookAt(threadId, asked + MINUTE);
    const sent = await lookAt(threadId, asked + (ANSWERS_ALONE.minutes + 1) * MINUTE);
    const [who, words, after] = sent
      ? (["guest", q.thanks, 9] as const)
      : (["host", q.answer, 34] as const);
    if (words) await say(repo, p, about, [[asked + after * MINUTE, who, words]]);
    await tx.execute(sql`update message_thread set unread_count = 0 where id = ${threadId}`);
  }
  await standing("checked_out");
  return asks.length;
}

/** The six usual messages, switched off as a new customer finds them, and a few replies kept to hand. */
export async function seedMessagingLibrary(
  c: Pick<WebContainer, "clock" | "crypto">,
  tx: Tx,
  { orgId, userId }: Pick<Desk, "orgId" | "userId">,
): Promise<void> {
  const t = await getTranslations({ locale: "en", namespace: "automatic" });
  const journey = new DrizzleJourneyRepository(tx, orgId, c.crypto);
  for (const m of READY_MADE.filter((r) => r.usual))
    await journey.save(
      null,
      {
        name: t(`ready.${m.key}`),
        trigger: m.trigger,
        offsetDays: m.offsetDays ?? null,
        atLocalTime: m.atLocalTime ?? null,
        conditions: { ...m.conditions },
        texts: m.texts,
        mainLocale: "en",
        quietHours: m.quietHours ?? null,
        madeFrom: m.key,
      },
      c.clock.now().toString(),
    );
  const repo = new DrizzleMessagingRepository(tx, orgId, c.crypto);
  for (const [name, category, texts] of SAVED_REPLIES)
    for (const [locale, body] of Object.entries(texts))
      await repo.saveTemplate({
        name,
        category,
        locale,
        channelScope: null,
        body,
        createdBy: userId,
      });
}
const SAVED_REPLIES: ReadonlyArray<[string, string, Record<string, string>]> = [
  [
    "Luggage",
    "arrival",
    {
      en: "Hi {{guest.first_name}}, you can leave your luggage with us from 10:00 on the day you arrive and until 18:00 on the day you leave. Just tell us when you will be there.",
      fr: "Bonjour {{guest.first_name}}, vous pouvez nous laisser vos bagages dès 10:00 le jour de votre arrivée et jusqu'à 18:00 le jour de votre départ. Dites-nous simplement à quelle heure vous passez.",
    },
  ],
  [
    "Taxi from the airport",
    "arrival",
    {
      en: "Hi {{guest.first_name}}, a taxi from the airport takes about 25 minutes and costs around 20 euros. The address to show the driver: {{property.address}}",
    },
  ],
  [
    "Receipt",
    "booking",
    {
      en: "Hi {{guest.first_name}}, of course. Please tell us the name and address that should be on the receipt, and you will have it here within a day.",
    },
  ],
];
