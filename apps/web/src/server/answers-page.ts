import {
  DrizzleAnswersProofRepository,
  type AnswerFigures,
  type LoggedAnswer,
  type PropertyAnswerSettings,
} from "@pms/db";
import {
  LOOK_BACK_DAYS,
  lookBack,
  tryAnswer,
  type AskerKind,
  type LookBack,
  type Rehearsed,
  type TriedAnswer,
} from "@pms/jobs";
import { INVENTED, writingLanguage } from "./automatic";
import { container } from "./container";
import { messaging } from "./inbox";
import { rightsOf } from "./rights";
import type { ActorCtx } from "./with-permission";

/**
 * The page behind the automatic answers (spec 09 §9.2c): what went out in the house's name, what
 * was left to people and why, and what would become of last month where nobody lets it yet.
 *
 * Personas: the `property_manager`, who decides what may leave without a person, and
 * `guest_relations`, who write down what is missing. The page and the API read here.
 */

export interface AnswersPage {
  places: PropertyAnswerSettings[];
  /** The last 30 days; null where no place has ever answered by itself. */
  figures: AnswerFigures | null;
  /** The last questions, the newest first; none for whoever may not read what guests write. */
  log: LoggedAnswer[];
  may: {
    manage: boolean;
    read: boolean;
    /** The page where the way in is set. */
    doors: boolean;
  };
}

const LINES = 60;

export async function answersProof(ctx: ActorCtx): Promise<DrizzleAnswersProofRepository> {
  return new DrizzleAnswersProofRepository(ctx.tx, ctx.orgId, (await container()).crypto);
}

/** What the record says of the last 30 days; null where nobody has let any of these places answer. */
export async function answerFigures(
  ctx: ActorCtx,
  places: readonly PropertyAnswerSettings[],
  propertyId?: string,
): Promise<AnswerFigures | null> {
  const since = (await container()).clock.now().subtract({ hours: 24 * LOOK_BACK_DAYS });
  const figures = await (await answersProof(ctx)).figures(since.toString(), propertyId);
  return figures.waited > 0 || places.some((p) => p.autoAnswer.on) ? figures : null;
}

export async function answersPage(ctx: ActorCtx): Promise<AnswersPage> {
  const may = await rightsOf(ctx);
  const places = await (await messaging(ctx)).answerSettings();
  const read = may("message:read");
  return {
    places,
    figures: await answerFigures(ctx, places),
    log: read ? await (await answersProof(ctx)).log({ limit: LINES }) : [],
    may: {
      manage: may("automation:manage") && may("template:manage"),
      read,
      doors: may("access_credential:read"),
    },
  };
}

/** Who looks at an answer that nobody has got: in their language, and the door covered. */
async function looking(ctx: ActorCtx, reader: string) {
  const { crypto, clock } = await container();
  const may = await rightsOf(ctx);
  return [
    { tx: ctx.tx, orgId: ctx.orgId, crypto, clock },
    { reader, covered: !may("access_credential:read") },
  ] as const;
}

/** The last 30 days, played again with what is written down today, or as if it were otherwise. */
export async function lastMonth(
  ctx: ActorCtx,
  { reader = ctx.locale, ...only }: Partial<Rehearsed> & { reader?: string } = {},
): Promise<LookBack> {
  return lookBack(...(await looking(ctx, reader)), only);
}

interface Asked {
  propertyId: string;
  text: string;
  asker: AskerKind;
}

/** A question somebody makes up, answered as a guest's would be. Nothing is sent or kept. */
export async function tryQuestion(
  ctx: ActorCtx,
  { reader = ctx.locale, ...i }: Asked & { reader?: string },
): Promise<TriedAnswer | null> {
  const [deps, look] = await looking(ctx, reader);
  return tryAnswer(deps, { ...i, name: INVENTED, language: await writingLanguage() }, look);
}
