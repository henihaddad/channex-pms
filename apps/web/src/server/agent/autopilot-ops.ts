import { getTranslations } from "next-intl/server";
import { z } from "zod";
import {
  AUTOPILOT_MODES,
  AUTOPILOT_TOPICS,
  type AutopilotSubject,
  type AutopilotTopic,
  type GuideSectionKind,
} from "@pms/core";
import type { AutopilotState } from "@pms/db";
import {
  reasonTexts,
  sourcesText,
  thingText,
  thingTitle,
  writeHref,
  type Sourced,
} from "../../components/autopilot-text";
import type { Say } from "../../components/smart-pricing-text";
import {
  autopilotOverview,
  LOOK_BACK_DAYS,
  setAutopilotMode,
  threadAutopilot,
  type AutopilotLogLine,
} from "../autopilot";
import { badRequest } from "../errors";
import type { ActorCtx } from "../with-permission";
import { op } from "./op";

/**
 * The inbox autopilot for the host's assistant and scripts (spec 09 §9.11, spec 04 §4.7a): what
 * it does, what it left to the team and why, in the console's own sentences, and its one switch.
 */

const id = z.string().min(1).max(64);

/** The console's words in English, the language an assistant is spoken to in here. */
async function words() {
  const [t, g] = await Promise.all([
    getTranslations({ locale: "en", namespace: "autopilot" }),
    getTranslations({ locale: "en", namespace: "guides.sections" }),
  ]);
  const say = t as unknown as Say;
  return {
    say,
    from: (parts: readonly Sourced[]) =>
      parts.length > 0
        ? sourcesText(parts, say, (kind: GuideSectionKind) => g(kind as never), "en")
        : null,
  };
}

const OUTCOME: Record<AutopilotState, string> = {
  waiting: "answers on its own at sendsAt unless somebody steps in",
  ready: "draft ready for the team",
  held: "left to the team",
  sent: "answered on its own",
  used: "the team sent its draft",
  stopped: "the team stopped its answer",
  passed: "the team answered",
  closed: "only a thank you, nothing to answer",
};

/** What it made of the last message of one conversation, if a person still has to look at it. */
export async function conversationAutopilot(ctx: ActorCtx, threadId: string, propertyId: string) {
  const { open, pausedUntil } = await threadAutopilot(ctx, threadId, propertyId);
  const { say, from } = await words();
  if (!open) return pausedUntil ? { pausedUntil } : null;
  return {
    outcome: OUTCOME[open.state],
    sendsAt: open.state === "waiting" ? open.sendAfter : null,
    because: reasonTexts(open.reasons, say, "en"),
    // the host's own words: ready to send, or to finish when it covers only part of the message
    draft: open.draft,
    draftCoversEverything: open.draft !== null && !open.partial,
    draftFrom: from(open.parts),
    ...(pausedUntil ? { pausedUntil } : {}),
  };
}

/** A missing answer as it was stored: `amenities:hairdryer`, or only the topic. */
function missingThing(key: string): { topic: AutopilotTopic; subject: AutopilotSubject | null } {
  const [topic, subject] = key.split(":");
  return { topic: topic as AutopilotTopic, subject: (subject as AutopilotSubject) ?? null };
}

export const getAutopilot = op({
  name: "get_autopilot",
  title: "Get the inbox autopilot",
  description:
    "What the inbox autopilot does with guest messages: its mode for all listings (off, draft = writes the answer for a person to send, send = answers on its own), the listings with a mode of their own, how it did in the last 30 days, every recent message with what became of it and why, and what guests asked that is written nowhere in the guide. It only uses the host's own guide, settings and listing. A good answer to 'how is the autopilot doing?', 'why did it not answer?' and 'what should I add to my guide?'.",
  permission: "message:read",
  scope: "organization",
  write: false,
  // guests' messages are in it
  subject: () => ({ kind: "autopilot", id: "log" }),
  schema: z.object({
    messages: z.coerce
      .number()
      .int()
      .min(0)
      .max(40)
      .default(10)
      .describe("How many recent messages to include (default 10)"),
  }),
  rest: { method: "GET", path: "/api/v1/autopilot" },
  run: async (ctx, i) => {
    const [view, { say, from }] = await Promise.all([autopilotOverview(ctx), words()]);
    const { byState, wrong, drafts, missing } = view.stats;
    const titles = new Map(view.listings.map((l) => [l.id, l.title]));
    const message = (m: AutopilotLogLine) => ({
      conversationId: m.threadId,
      propertyId: m.propertyId,
      listing: m.propertyTitle,
      guest: m.guestName,
      at: m.at,
      message: m.question,
      outcome: OUTCOME[m.state],
      because: reasonTexts(m.reasons, say, "en"),
      answeredFrom: from(m.parts),
      ...(m.wrong ? { markedWrong: true } : {}),
    });
    return {
      mode: view.settings.mode,
      waitMinutes: view.settings.waitMinutes,
      hours: view.settings.hours,
      leftToTheTeam: AUTOPILOT_TOPICS.filter((x) => !view.settings.topics.includes(x)).map((x) =>
        thingTitle({ topic: x }, say, "en"),
      ),
      days: LOOK_BACK_DAYS,
      counts: {
        answeredOnItsOwn: byState.sent,
        draftsTheTeamSent: byState.used,
        leftToTheTeam: byState.held + byState.ready + byState.passed + byState.stopped,
        onlyThanks: byState.closed,
        markedWrong: wrong,
      },
      lastDrafts: { sent: drafts.used, withoutChanges: drafts.unchanged },
      writtenNowhere: missing.map((m) => {
        const thing = missingThing(m.key);
        return {
          about: thingText(thing, say),
          asked: m.count,
          listings: m.propertyIds.map((p) => ({
            propertyId: p,
            listing: titles.get(p) ?? "",
            page: writeHref(p, thing.topic, "en"),
          })),
        };
      }),
      listings: view.listings.map((l) => ({
        propertyId: l.id,
        listing: l.title,
        mode: l.mode,
        ownMode: l.own !== null,
        stopped: l.stopped,
        guideLanguages: l.languages,
        cannotAnswer: AUTOPILOT_TOPICS.filter((x) => !l.topics.includes(x)).map((x) =>
          thingTitle({ topic: x }, say, "en"),
        ),
      })),
      messages: view.log.slice(0, i.messages).map(message),
    };
  },
});

export const setAutopilot = op({
  name: "set_autopilot",
  title: "Set the inbox autopilot",
  description:
    "Choose what the inbox autopilot does with new guest messages: off; draft (writes the answer, a person sends it); send (answers on its own after waitMinutes, and leaves everything it is not sure of to the team). Without propertyId this counts for every listing that has no mode of its own; with propertyId for that listing only, and mode same makes it follow the others again. With send, guests get answers nobody read first: say so and get a clear yes from the host.",
  permission: "automation:manage",
  scope: "organization",
  // one setting for every listing
  orgWide: true,
  write: true,
  subject: (i) => ({ kind: "autopilot", id: i.propertyId ?? "portfolio" }),
  schema: z.object({
    mode: z.enum([...AUTOPILOT_MODES, "same"]).describe("off, draft, send, or same"),
    propertyId: id.optional().describe("Only this listing (from list_properties)"),
  }),
  rest: { method: "PUT", path: "/api/v1/autopilot" },
  run: async (ctx, i) => {
    if (i.mode === "same" && !i.propertyId)
      throw badRequest("mode same needs a propertyId: it makes one listing follow the others");
    await setAutopilotMode(ctx, i.propertyId ?? null, i.mode === "same" ? null : i.mode);
    const { settings, listings } = await autopilotOverview(ctx);
    return {
      mode: settings.mode,
      waitMinutes: settings.waitMinutes,
      listings: listings.map((l) => ({
        propertyId: l.id,
        listing: l.title,
        mode: l.mode,
        ownMode: l.own !== null,
      })),
    };
  },
});
