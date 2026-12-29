import { Id, pickGuide, sectionWritten, type AssistantFeature } from "@pms/core";
import {
  DrizzleGuideRepository,
  DrizzleOperationsRepository,
  rawRows,
  sql,
  type InboxSettings,
  type ThreadDetail,
} from "@pms/db";
import { answersFor, replyGlue, sayToGuest, type ThreadAnswers } from "@pms/jobs";
import type { ActorCtx } from "./with-permission";
import { container } from "./container";
import { messaging } from "./inbox";
import { stayCard, type StayCard } from "./stay-card";
import { assistantRepo, mayDo } from "./assistant";
import { autoAnswerDesk, type AutoAnswerDesk } from "./auto-answers";

/** Text the composer can drop in at the cursor: the guide, section by section. */
export interface ReplyInsert {
  id: string;
  /** A guide section, or one of our own sentences. */
  kind: string;
  text: string;
}
/** A written reply that has not left: waiting for its time, or held because the guest wrote first. */
export interface WaitingReply {
  id: string;
  body: string;
  state: "scheduled" | "held";
  at: string;
}
export interface ThreadIssue {
  id: string;
  category: string;
  severity: string;
  description: string;
  state: string;
  assigneeName: string | null;
  closedAt: string | null;
}

/** Everything beside the messages of an open conversation (spec 09 §9.2a, §9.4). */
export interface ReplyDesk {
  answers: ThreadAnswers;
  /** Whether the answer goes out by itself, and what did (spec 09 §9.2b). */
  auto: AutoAnswerDesk;
  /** This person's own unsent text. */
  mine: string | null;
  /** Colleagues with something typed here, the most recent first. */
  others: Array<{ name: string; at: string }>;
  waiting: WaitingReply[];
  issues: ThreadIssue[];
  /** A repair from this conversation was finished after our last message: the guest should hear it. */
  fixed: { id: string; text: string } | null;
  inserts: ReplyInsert[];
  stay: StayCard | null;
  settings: InboxSettings;
  /** The organization's model as the reply box needs it: never its key (spec 09 §9.3a). */
  assistant: { name: string | null; features: AssistantFeature[]; mayConnect: boolean };
  /** The property's wall clock now, "HH:MM", so nobody writes to a sleeping guest by accident. */
  localTime: string;
}

export async function replyDesk(ctx: ActorCtx, detail: ThreadDetail): Promise<ReplyDesk> {
  const c = await container();
  const repo = await messaging(ctx);
  const look = { covered: !(await mayDo(ctx, "access_credential:read")) };
  const answers = await answersFor(
    { tx: ctx.tx, orgId: ctx.orgId, crypto: c.crypto, clock: c.clock },
    detail,
    ctx.locale,
    look,
  );
  const model = await (await assistantRepo(ctx)).get();
  const issues = await new DrizzleOperationsRepository(ctx.tx, ctx.orgId).issuesForThread(
    detail.id,
  );
  const lastOut = detail.lastOutboundAt;
  const done = issues.find(
    (i) => i.state === "closed" && i.closedAt && (!lastOut || later(i.closedAt, lastOut)),
  );
  const say = { language: answers.language, currency: answers.currency };
  const [room] = detail.booking
    ? await rawRows<{ id: string }>(
        ctx.tx,
        sql`select id from booking_room where booking_id = ${detail.booking.id} order by id limit 1`,
      )
    : [];
  return {
    answers,
    auto: await autoAnswerDesk(ctx, detail, answers, look),
    mine: await repo.draftOf(detail.id, ctx.userId),
    others: detail.drafts
      .filter((d) => d.userId !== ctx.userId)
      .map((d) => ({ name: d.name, at: d.at })),
    waiting: detail.messages.flatMap((m) =>
      (m.deliveryState === "scheduled" || m.deliveryState === "held") && m.scheduledFor
        ? [{ id: m.id, body: m.body, state: m.deliveryState, at: m.scheduledFor }]
        : [],
    ),
    issues: issues.map((i) => ({
      id: i.id,
      category: i.category,
      severity: i.severity,
      description: i.description,
      state: i.state,
      assigneeName: i.assigneeName,
      closedAt: i.closedAt,
    })),
    fixed: done ? { id: done.id, text: sayToGuest("fixed", {}, say) } : null,
    inserts: await inserts(ctx, detail.propertyId, answers),
    stay: room ? await stayCard(ctx, detail.propertyId, room.id) : null,
    settings: await repo.inboxSettings(detail.propertyId),
    assistant: {
      name: model?.modelName ?? null,
      features: model?.features ?? [],
      mayConnect: await mayDo(ctx, "org:update"),
    },
    localTime: new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      timeZone: detail.timezone,
    }).format(new Date(c.clock.now().toString())),
  };
}

/** A repair job from a conversation: the room and the stay come from the booking (spec 08 §8.8). */
export async function reportProblem(
  ctx: ActorCtx,
  i: {
    threadId: string;
    propertyId: string;
    category: string;
    severity: string;
    description: string;
  },
): Promise<string> {
  const [at] = await rawRows<{
    bookingId: string | null;
    unitId: string | null;
    messageId: string | null;
  }>(
    ctx.tx,
    sql`select t.booking_id as "bookingId", coalesce(br.assigned_unit_id, u.id) as "unitId",
        (select m.id from message m where m.thread_id = t.id and m.direction = 'inbound' and m.kind = 'guest_message' order by m.sent_at desc limit 1) as "messageId"
      from message_thread t left join lateral (select assigned_unit_id from booking_room where booking_id = t.booking_id order by id limit 1) br on true
        left join lateral (select id from unit where property_id = t.property_id and is_system_managed and archived_at is null limit 1) u on true
      where t.id = ${i.threadId}`,
  );
  const id = Id.next();
  await new DrizzleOperationsRepository(ctx.tx, ctx.orgId).insertIssue({
    id,
    propertyId: i.propertyId,
    unitId: at?.unitId ?? null,
    reportedBy: ctx.userId,
    reportedVia: "guest",
    severity: i.severity,
    category: i.category,
    description: i.description,
    bookingId: at?.bookingId ?? null,
    threadId: i.threadId,
    messageId: at?.messageId ?? null,
  });
  return id;
}

const later = (a: string, b: string): boolean => new Date(a).getTime() > new Date(b).getTime();

/** The published guide in the guest's language, one piece of text per section. */
async function inserts(
  ctx: ActorCtx,
  propertyId: string,
  answers: ThreadAnswers,
): Promise<ReplyInsert[]> {
  const guides = await new DrizzleGuideRepository(ctx.tx, ctx.orgId).forProperty(propertyId);
  const guide = pickGuide(
    guides.filter((g) => g.published),
    answers.language,
  );
  const { fieldLabels } = replyGlue(answers.language, null);
  const say = { language: answers.language, currency: answers.currency };
  return [
    ...(guide?.sections ?? []).filter(sectionWritten).map((s) => ({
      id: `guide:${s.kind}`,
      kind: s.kind,
      text: [
        ...Object.entries(s.fields ?? {})
          .filter(([, v]) => v.trim() !== "")
          .map(([k, v]) => `${fieldLabels?.[`${s.kind}_${k}`] ?? k}: ${v.trim()}`),
        s.body.trim(),
      ]
        .filter(Boolean)
        .join("\n"),
    })),
    ...(["will_answer", "problem_seen", "fixed"] as const).map((k) => ({
      id: `say:${k}`,
      kind: k,
      text: sayToGuest(k, {}, say),
    })),
  ];
}

/** What cannot wait comes first in "Needs reply", then the rest as it was (spec 09 §9.2a). */
export const urgentFirst = <
  T extends {
    triage: { urgency: "now" | "today" | "normal" } | null;
    sla: { needsReply: boolean };
  },
>(
  rows: readonly T[],
): T[] => {
  const rank = (r: T): number =>
    !r.sla.needsReply ? 2 : r.triage?.urgency === "now" ? 0 : r.triage?.urgency === "today" ? 1 : 2;
  return [...rows].sort((a, b) => rank(a) - rank(b));
};
