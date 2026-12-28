import { FakeClock } from "@pms/core";
import { asSystem, DrizzleAutopilotRepository, DrizzleMessagingRepository, sql } from "@pms/db";
import { runAutomation, runAutopilot } from "@pms/jobs";
import { showcaseGuest } from "./showcase-data.js";
import { dayFrom, staysOf, type Kit, type MadeBooking } from "./showcase-kit.js";

/**
 * What guests asked in the last weeks. The answers are in the guide or the booking, all but one:
 * a person answered that, and the autopilot page asks the host to write it down.
 */
const ASKED: ReadonlyArray<{
  daysAgo: number;
  at: string;
  /** Where the guest was: in the home, or on the way to it. */
  moment: "in_house" | "arriving";
  language: string;
  text: string;
  reply?: string;
}> = [
  {
    daysAgo: 19,
    at: "19:12",
    moment: "in_house",
    language: "en",
    text: "Hi, what is the wifi password?",
  },
  {
    daysAgo: 17,
    at: "09:41",
    moment: "arriving",
    language: "en",
    text: "Good morning! From what time can we check in?",
  },
  {
    daysAgo: 16,
    at: "20:26",
    moment: "in_house",
    language: "fr",
    text: "Bonsoir, à quelle heure est le départ ?",
  },
  {
    daysAgo: 13,
    at: "13:05",
    moment: "arriving",
    language: "es",
    text: "Hola, ¿a qué hora es la entrada?",
  },
  {
    daysAgo: 12,
    at: "21:48",
    moment: "in_house",
    language: "en",
    text: "How does the heating work?",
  },
  {
    daysAgo: 10,
    at: "10:17",
    moment: "arriving",
    language: "pt",
    text: "Bom dia, qual é a morada?",
  },
  {
    daysAgo: 9,
    at: "15:40",
    moment: "in_house",
    language: "en",
    text: "Hi, is there an iron in the flat?",
    reply: "Yes, it is in the hall cupboard, next to the router.",
  },
  {
    daysAgo: 8,
    at: "18:30",
    moment: "in_house",
    language: "en",
    text: "Thank you, everything is perfect!",
  },
  {
    daysAgo: 6,
    at: "12:20",
    moment: "in_house",
    language: "en",
    text: "Where would you go for dinner nearby?",
  },
  {
    daysAgo: 4,
    at: "08:36",
    moment: "arriving",
    language: "en",
    text: "Hello, what is the address please?",
  },
  { daysAgo: 2, at: "22:14", moment: "in_house", language: "fr", text: "Merci beaucoup !" },
];

/** So many days of messages went out by themselves before today. */
const DAYS = 12;
/** A minute after the hours the ready-made messages go out at. */
const TICKS = ["10:01", "11:01", "17:01"];

/**
 * The last weeks as they were with everything switched on: the messages that went out by
 * themselves, and the questions the autopilot answered at night. The product's own jobs do the
 * work, only their clock stands in the past. A job reads what is there, so this comes before
 * today's conversations exist.
 */
export async function seedPast(k: Kit): Promise<void> {
  const clock = new FakeClock(k.nowIso);
  const then: Kit = { ...k, clock };
  const steps: Array<{ at: string; run: () => Promise<unknown> }> = [];
  for (let day = -DAYS; day <= 0; day++)
    for (const time of TICKS)
      steps.push({ at: instantOf(k, day, time), run: () => runAutomation(then, k.orgId) });
  const taken = new Set<string>();
  for (const q of ASKED) {
    const stay = stayAt(k, q, taken);
    if (!stay) continue;
    taken.add(stay.id);
    const at = instantOf(k, -q.daysAgo, q.at);
    steps.push({ at, run: () => ask(then, stay, q.text, at) });
    // it reads the message at once, and answers when nobody else did within ten minutes
    for (const minutes of [1, 12])
      steps.push({ at: later(at, minutes), run: () => runAutopilot(then, k.orgId) });
    const { reply } = q;
    if (reply)
      steps.push({ at: later(at, 25), run: () => answer(then, stay, reply, later(at, 25)) });
  }
  for (const step of steps.sort((a, b) => a.at.localeCompare(b.at))) {
    if (step.at >= k.nowIso) break;
    clock.set(step.at);
    await step.run();
  }
  // a run notes the moment it was written down
  await asSystem(k.db, k.orgId, (tx) =>
    tx.execute(
      sql`update automation_run r
          set executed_at = coalesce((select m.sent_at from message m where m.id = r.message_id), r.scheduled_for, r.executed_at)
          where r.org_id = ${k.orgId}`,
    ),
  );
}

const instantOf = (k: Kit, days: number, time: string): string =>
  `${dayFrom(k, days)}T${time}:00.000Z`;

const later = (iso: string, minutes: number): string =>
  new Date(Date.parse(iso) + minutes * 60_000).toISOString();

/** A stay that fits the question, in a home with a complete guide; one by a guest who speaks so if there is one. */
function stayAt(
  k: Kit,
  q: (typeof ASKED)[number],
  taken: ReadonlySet<string>,
): MadeBooking | undefined {
  const day = dayFrom(k, -q.daysAgo);
  const next = dayFrom(k, 1 - q.daysAgo);
  const soon = dayFrom(k, 3 - q.daysAgo);
  const told = new Set(k.listings.filter((l) => l.spec.guide === "full").map((l) => l.id));
  const fits = staysOf(
    k,
    (b) =>
      told.has(b.propertyId) &&
      !taken.has(b.id) &&
      b.bookedOn < day &&
      (q.moment === "arriving"
        ? b.arrival > day && b.arrival <= soon
        : b.arrival < day && b.departure > next),
  );
  return (
    fits.find((b) => showcaseGuest(Number(b.guest)).language === q.language) ??
    fits.find((b) => showcaseGuest(Number(b.guest)).language === "en") ??
    fits[0]
  );
}

async function ask(k: Kit, stay: MadeBooking, text: string, at: string): Promise<void> {
  await asSystem(k.db, k.orgId, async (tx) => {
    const repo = new DrizzleMessagingRepository(tx, k.orgId, k.crypto);
    const threadId = await repo.threadOf(stay.id);
    if (threadId) await repo.addInboundGuestMessage(threadId, text, at);
  });
}

/** What the autopilot left to a person, answered by Rui twenty minutes later. */
async function answer(k: Kit, stay: MadeBooking, body: string, at: string): Promise<void> {
  const by = k.team.rui!.id;
  await asSystem(k.db, k.orgId, async (tx) => {
    const repo = new DrizzleMessagingRepository(tx, k.orgId, k.crypto);
    const thread = await repo.threadForBooking(stay.id);
    if (!thread) return;
    const messageId = await repo.queueGuestMessage(thread.id, {
      authorType: "staff",
      authorId: by,
      body,
      sentAt: at,
    });
    await new DrizzleAutopilotRepository(tx, k.orgId, k.crypto).settleByReply(thread.id, {
      body,
      messageId,
      by,
      nowIso: at,
    });
  });
}
