import { getTranslations } from "next-intl/server";
import { z } from "zod";
import {
  HOUSE_ASKS,
  TOPIC_KEYS,
  withoutEnding,
  type AnswerOutcome,
  type Doubt,
  type Gap,
  type HouseAnswers,
  type Reason,
} from "@pms/core";
import type { AnswerFigures, PropertyAnswerSettings, ThreadDetail } from "@pms/db";
import { ASKERS, LOOK_BACK_DAYS, type LookBack, type ThreadAnswers } from "@pms/jobs";
import { given } from "@/api/given";
import { gapHref, gapWords, whyWords, type SayAnswers } from "@/lib/auto-answers";
import { answerFigures, answersProof, lastMonth, tryQuestion } from "../answers-page";
import { answerHere, autoAnswerDesk, HERE } from "../auto-answers";
import { container } from "../container";
import { forbidden, HttpProblem, notFound } from "../errors";
import { assertThreadInProperty, messaging } from "../inbox";
import type { ActorCtx } from "../with-permission";
import { byProperty, hour, id, op } from "./op";

/**
 * Answers that go out by themselves, for the host's assistant (spec 04 §4.7a, spec 09 §9.2c): why
 * one waited, what guests ask that is written nowhere, and other rules tried on last month before
 * anybody switches them on. The reasons are the console's own sentences.
 */

const words = async () =>
  (await getTranslations({ locale: "en", namespace: "replies" })) as unknown as SayAnswers;

const whys = (t: SayAnswers, reasons: readonly Reason[], unsure: readonly Doubt[] = []) =>
  reasons.map((r) => whyWords(t, r, "en", unsure));

/** Whether an answer goes out by itself in this conversation, or what leaves it to a person. */
export async function automaticHere(ctx: ActorCtx, detail: ThreadDetail, answers: ThreadAnswers) {
  const { now } = await autoAnswerDesk(ctx, detail, answers, { covered: true });
  switch (now?.state) {
    case "goes":
      return {
        becomes: "goes out by itself" as const,
        at: now.at,
        ...(now.writing ? { waitsWhileSomebodyWrites: true as const } : {}),
      };
    case "stopped":
      return { becomes: "held back" as const, by: now.by };
    case "left":
      return {
        becomes: "left to a person" as const,
        because: whys(await words(), now.reasons, now.unsure),
      };
    case undefined:
      return null;
  }
}

const settingsOf = ({ autoAnswer, houseAnswers, ...p }: PropertyAnswerSettings) => ({
  propertyId: p.id,
  property: p.title,
  answersByItself: autoAnswer.on,
  afterMinutes: autoAnswer.minutes,
  onlyBetween: autoAnswer.hours,
  leftToPeople: autoAnswer.keep,
  standingAnswers: houseAnswers,
  guidePublished: p.guide,
  ...(p.killSwitch ? { automaticSendingStopped: true as const } : {}),
});

const often = (t: SayAnswers, left: AnswerFigures["left"]) =>
  left.map(({ why, n }) => ({ why: whyWords(t, { why }, "en"), times: n }));

const recordOf = (t: SayAnswers, f: AnswerFigures) => ({
  questions: f.waited,
  answeredByItself: f.sent,
  ofThoseAtNight: f.atNight,
  markedWrong: f.wrong,
  teamWasQuicker: f.passed,
  heldBack: f.stopped,
  leftToPeople: f.left.reduce((n, l) => n + l.n, 0),
  because: often(t, f.left),
});

/** How many examples an answer brings: enough to judge by. */
const EXAMPLES = 3;

const playedOf = (t: SayAnswers, { byItself, left, ...back }: LookBack) => ({
  questions: back.waited,
  withoutAPerson: byItself.n,
  ofThoseAtNight: byItself.atNight,
  peopleTookMinutes: byItself.took,
  teamWasQuicker: back.quicker,
  leftToPeople: left.n,
  because: often(t, left.why),
  examples: byItself.some.slice(0, EXAMPLES).map((q) => ({
    guestAsked: q.said,
    answer: q.answer,
    ...(q.meaning ? { inEnglish: q.meaning } : {}),
  })),
});

const consoleAt = async () => withoutEnding((await container()).config.NEXT_PUBLIC_APP_URL, "/");

/** What is written nowhere, and where somebody writes it. */
const missing = (t: SayAnswers, base: string, gap: Gap, propertyId: string) => ({
  what: gapWords(t, gap, "en"),
  ...(gap.at === "guide" ? { guideSection: gap.section } : {}),
  writeItAt: `${base}${gapHref(gap, propertyId)}`,
});

const BECAME: Record<Exclude<AnswerOutcome, "closed">, string> = {
  waiting: "goes out by itself soon",
  sent: "answered by itself",
  left: "left to a person",
  passed: "a person was quicker",
  stopped: "held back",
};

/** Lines that are written nowhere an answer names; the page has them all. */
const MOST = 15;

export const getAutomaticAnswers = op({
  name: "get_automatic_answers",
  title: "Automatic answers",
  description:
    "What each property answers by itself and how that goes. A property that may answers a guest from its own guide, settings and booking, and leaves everything else to people: problems, prices, changes, unhappy guests and whatever is written nowhere. places: how each is set. record: what became of the questions of the last 30 days where it is switched on, with why the others were left to people. lastMonth: what would have become of the other questions of these days with what is written today. writtenNowhere: what guests asked and nobody has written down, the most asked first; ask the host, then write it with write_in_guide (guideSection says where) or, for a yes or no, with set_automatic_answers. questions: the last ones, each with what became of it and why. Use it for 'why did it not answer?', 'how is it doing?' and 'what should I add to my guide?'.",
  permission: "message:read",
  scope: "organization",
  write: false,
  audit: false,
  schema: z.object({
    propertyId: id.optional().describe("One property; omit for all"),
    questions: given(z.number().int().min(0).max(40))
      .default(10)
      .describe("How many of the last questions to bring"),
  }),
  rest: { method: "GET", path: "/api/v1/answers" },
  run: async (ctx, { propertyId, questions }) => {
    const only = propertyId ? { propertyId } : {};
    const every = await (await messaging(ctx)).answerSettings();
    const places = propertyId ? every.filter((p) => p.id === propertyId) : every;
    if (propertyId && places.length === 0) throw notFound();
    const figures = await answerFigures(ctx, places, propertyId);
    const back = await lastMonth(ctx, { reader: "en", ...only });
    const log =
      questions > 0 ? await (await answersProof(ctx)).log({ limit: questions, ...only }) : [];
    const [t, base] = [await words(), await consoleAt()];
    return {
      days: LOOK_BACK_DAYS,
      places: places.map(settingsOf),
      record: figures && recordOf(t, figures),
      lastMonth: back.waited > 0 ? playedOf(t, back) : null,
      writtenNowhere: back.nowhere.slice(0, MOST).map(({ gap, n, quote, places: where }) => ({
        ...missing(t, base, gap, where[0]!.id),
        timesAsked: n,
        lastAskedAs: quote,
        places: where.map((p) => ({ propertyId: p.id, property: p.title, timesAsked: p.n })),
      })),
      questions: log.flatMap(({ state, ...q }) =>
        state === "closed"
          ? []
          : [
              {
                conversationId: q.threadId,
                property: q.propertyTitle,
                guest: q.guestName,
                at: q.at,
                asked: q.said,
                became: BECAME[state],
                ...(state === "left" ? { because: whys(t, q.reasons, q.unsure) } : {}),
                ...(q.by ? { by: q.by } : {}),
                ...(q.answer ? { answer: q.answer } : {}),
                ...(q.wrong ? { markedWrong: true as const } : {}),
              },
            ],
      ),
    };
  },
});

const yesOrNo = z.enum(["yes", "no"]).nullable().optional();

/** The answers as they stand after a change: null takes one away. */
function changed(had: HouseAnswers, to: Partial<Record<keyof HouseAnswers, "yes" | "no" | null>>) {
  const out: HouseAnswers = {};
  for (const ask of HOUSE_ASKS) {
    const answer = to[ask] === undefined ? had[ask] : to[ask];
    if (answer) out[ask] = answer;
  }
  return out;
}

export const setAutomaticAnswers = op({
  name: "set_automatic_answers",
  title: "Set automatic answers",
  description:
    "Let one property answer guests by itself, or not, and say when and what. Only what is given changes. First call it without confirm: it saves nothing, plays the last 30 days again with these rules and says how many questions would have had an answer without a person, with examples to show the host. Guests then get answers nobody read first, so get a clear yes, and call it again with confirm true. Switched on, it answers what guests write from then on. Switching it off needs no trial: confirm true at once. The answer has the settings `before`, to put them back.",
  permission: "automation:manage",
  scope: "property",
  write: true,
  resolveScope: byProperty,
  subject: byProperty,
  schema: z.object({
    propertyId: id,
    on: z.boolean().optional().describe("Whether it answers by itself"),
    afterMinutes: given(z.number().int().min(1).max(120))
      .optional()
      .describe("How long an answer waits, so that somebody on the team can be quicker"),
    onlyBetween: z
      .object({ from: hour, to: hour })
      .nullable()
      .optional()
      .describe('Only at these hours there, such as {from: "22:00", to: "08:00"}; null: any time'),
    leaveToPeople: z
      .array(z.enum(TOPIC_KEYS as [string, ...string[]]))
      .optional()
      .describe("Every kind of question that people always answer; a kind left out is allowed"),
    standingAnswers: z
      .object({ pets: yesOrNo, breakfast: yesOrNo, children: yesOrNo, luggage: yesOrNo })
      .partial()
      .optional()
      .describe(
        "One yes or no for every guest: pets are welcome, breakfast is included, there is a cot or a high chair (children), luggage can stay before or after; null: ask the host each time",
      ),
    confirm: z.boolean().default(false).describe("false: only play last month. true: save it"),
  }),
  looks: (i) => !i.confirm,
  rest: { method: "PUT", path: "/api/v1/answers" },
  run: async (ctx, i) => {
    if (i.standingAnswers && !ctx.can("template:manage", byProperty(i)))
      throw forbidden("template:manage", "no_grant");
    const repo = await messaging(ctx);
    const had = (await repo.answerSettings()).find((p) => p.id === i.propertyId);
    if (!had) throw notFound();
    const autoAnswer = {
      ...had.autoAnswer,
      on: i.on ?? had.autoAnswer.on,
      minutes: i.afterMinutes ?? had.autoAnswer.minutes,
      hours: i.onlyBetween === undefined ? had.autoAnswer.hours : i.onlyBetween,
      keep: (i.leaveToPeople as typeof had.autoAnswer.keep | undefined) ?? had.autoAnswer.keep,
    };
    const houseAnswers = changed(had.houseAnswers, i.standingAnswers ?? {});
    const both = { ...settingsOf({ ...had, autoAnswer, houseAnswers }), before: settingsOf(had) };
    if (!i.confirm) {
      const asIf = { propertyId: i.propertyId, asIf: { autoAnswer, houseAnswers } };
      const played = autoAnswer.on ? await lastMonth(ctx, { reader: "en", ...asIf }) : null;
      return {
        saved: false,
        ...both,
        days: LOOK_BACK_DAYS,
        lastMonth: played && playedOf(await words(), played),
        note: "Nothing was saved. Call again with confirm true when the host agrees.",
      };
    }
    await repo.setAutoAnswer(i.propertyId, autoAnswer, (await container()).clock.now().toString());
    for (const ask of HOUSE_ASKS)
      if (houseAnswers[ask] !== had.houseAnswers[ask])
        await repo.setHouseAnswer(i.propertyId, ask, houseAnswers[ask] ?? null);
    return { saved: true, ...both };
  },
});

export const tryAutomaticAnswer = op({
  name: "try_automatic_answer",
  title: "Try a question",
  description:
    "What a guest who writes this now would get from a property: the answer, whether it would go out by itself, or why a person would have to answer, and what is written nowhere for it. Nothing is sent and nothing is kept. Use it after a change of the guide or the settings, or to show the host what automatic answers are like. Codes for doors stay covered (•••).",
  permission: "template:read",
  scope: "organization",
  write: false,
  audit: false,
  schema: z.object({
    propertyId: id,
    text: z.string().trim().min(1).max(1_000).describe("What the guest writes, in any language"),
    asker: z
      .enum(ASKERS)
      .default("there")
      .describe(
        "asking: has not booked; coming: arrives in two weeks; there: is in the place now. Some answers depend on it: the Wi-Fi password is for guests who are about to arrive",
      ),
  }),
  rest: { method: "GET", path: "/api/v1/answers/try" },
  run: async (ctx, i) => {
    const place = (await (await messaging(ctx)).answerSettings()).find(
      (p) => p.id === i.propertyId,
    );
    const tried = place && (await tryQuestion(ctx, { reader: "en", ...i }));
    if (!tried) throw notFound();
    const [t, base] = [await words(), await consoleAt()];
    return {
      propertyId: place.id,
      property: place.title,
      becomes: tried.closed
        ? "nobody waits for an answer to this"
        : tried.goesAt
          ? "answered by itself"
          : "left to a person",
      ...(tried.goesAt ? { goesOutAt: tried.goesAt } : {}),
      // it says what would become of it, whether or not the host has let it
      answersByItself: place.autoAnswer.on,
      because: whys(t, tried.reasons, tried.unsure),
      answer: tried.answer === "" ? null : { language: tried.language, text: tried.answer },
      ...(tried.meaning ? { inEnglish: tried.meaning } : {}),
      writtenNowhere: tried.nowhere.map((gap) => missing(t, base, gap, place.id)),
    };
  },
});

export const holdAutomaticAnswer = op({
  name: "hold_automatic_answer",
  title: "Hold an automatic answer back",
  description:
    "For an answer that is about to go out by itself (open.automatic in read_conversation). stop: it does not go out, the guest waits for a person. resume: it goes out after all. by_hand: people answer in this conversation from now on, and what waits is stopped. by_itself: automatic answers go out here again, from the guest's next message on. To answer in its place, only send_message is needed: the automatic one then stays where it is.",
  permission: "message:send",
  scope: "property",
  write: true,
  resolveScope: byProperty,
  subject: (i) => ({ kind: "automatic_answer", id: i.conversationId }),
  schema: z.object({
    conversationId: id,
    propertyId: id.describe("The conversation's propertyId"),
    what: z.enum(HERE),
  }),
  rest: {
    method: "POST",
    path: "/api/v1/conversations/{id}/automatic-answer",
    idKey: "conversationId",
  },
  run: async (ctx, i) => {
    await assertThreadInProperty(ctx, i.conversationId, i.propertyId);
    if (!(await answerHere(ctx, i.conversationId, i.what)))
      throw new HttpProblem(
        409,
        "nothing_waits",
        "There is nothing to hold back or to let go here",
        "It has already gone out, somebody has answered, or the property does not answer by itself",
      );
    return { conversationId: i.conversationId, done: i.what };
  },
});

export const ANSWER_OPS = [
  getAutomaticAnswers,
  setAutomaticAnswers,
  tryAutomaticAnswer,
  holdAutomaticAnswer,
] as const;
