import {
  AUTOPILOT_LANGUAGES,
  baseUrl,
  pickVariant,
  promotionalWarnings,
  type AutopilotLanguage,
  type FilledPiece,
  type MessageTemplate,
} from "@pms/core";
import { DrizzleMessagingRepository, listingWords, type ListingWords } from "@pms/db";
import { previewText, READY_MESSAGES, readyMessage, type ReadyKey } from "@pms/jobs";
import type { RuleMoment } from "../components/automation-text";
import { checkInMessages } from "./check-in-setup";
import { container } from "./container";
import { already, makeReady, type ReadyMessage } from "./ready-messages";
import { offerMessages } from "./stay-extras";
import type { ActorCtx } from "./with-permission";
import { portfolioToday } from "./today";

/** What a listing does not say, and what that does to a message there. */
export interface MessageGap {
  variable: string;
  /** The message is not sent there; otherwise only the part that needs it is left out. */
  stops: boolean;
  listings: Array<{ id: string; title: string }>;
}

export interface LibraryMessage {
  key: ReadyKey;
  on: boolean;
  /** The rule that does this job; before the first switch there is none. */
  rule: { id: string; name: string } | null;
  /** The host wrote or changed the text. */
  own: boolean;
  /** Languages it is written in: a guest who reads another one gets English, or what there is. */
  languages: string[];
  when: RuleMoment;
  minNights: number | null;
  pieces: readonly FilledPiece[];
  gaps: MessageGap[];
}

export interface MessageLibrary {
  listings: Array<{ id: string; title: string }>;
  /** Whose guest the messages are shown to; null while there is no listing. */
  listing: string | null;
  language: AutopilotLanguage;
  messages: LibraryMessage[];
  /** Messages with a page of their own, which go out between these. */
  others: Record<"invite" | "remind" | "offersBefore" | "offersLeaving", ReadyMessage | null>;
}

/** These two belong to the online check-in and to the extras, whatever moment they go out at. */
const ELSEWHERE = ["{{stay.check_in}}", "{{stay.offers}}"];

async function rulesHere(ctx: ActorCtx) {
  const repo = new DrizzleMessagingRepository(ctx.tx, ctx.orgId, (await container()).crypto);
  const templates = await repo.listTemplates();
  const byId = new Map(templates.map((t) => [t.id, t]));
  const rules = (await repo.listRules()).filter((r) => {
    const body = byId.get(r.templateId)?.body;
    // a rule whose text is gone does no job any more
    return body !== undefined && !ELSEWHERE.some((v) => body.includes(v));
  });
  return { repo, templates, byId, rules };
}

/** What stops a message at some listings, or shortens it, one line for every thing to write down. */
function gapsOf(
  body: string,
  listings: readonly ListingWords[],
  how: { language: string; today: string; appUrl: string },
): MessageGap[] {
  const gaps = new Map<string, MessageGap>();
  for (const l of listings) {
    const seen = previewText(body, l, how);
    for (const [stops, variables] of [
      [true, seen.missing],
      [false, seen.leftOut],
    ] as const)
      for (const variable of variables) {
        // nobody has been given a place to write these yet; a code comes with its hours
        if (variable.startsWith("unit.") || variable.startsWith("access.valid")) continue;
        const key = `${variable}:${String(stops)}`;
        const gap = gaps.get(key) ?? { variable, stops, listings: [] };
        gap.listings.push({ id: l.propertyId, title: l.title });
        gaps.set(key, gap);
      }
  }
  return [...gaps.values()].sort((a, b) => Number(b.stops) - Number(a.stops));
}

export async function messageLibrary(
  ctx: ActorCtx,
  wish: { listing?: string | null; language?: string | null },
): Promise<MessageLibrary> {
  const c = await container();
  const listings = await listingWords(ctx.tx);
  const chosen = listings.find((l) => l.propertyId === wish.listing) ?? listings[0] ?? null;
  const language =
    AUTOPILOT_LANGUAGES.find((l) => l === wish.language) ??
    AUTOPILOT_LANGUAGES.find((l) => l === ctx.locale) ??
    "en";
  const how = {
    language,
    today: (await portfolioToday(ctx)).toString(),
    appUrl: baseUrl(c.config.NEXT_PUBLIC_APP_URL),
  };
  const { templates, byId, rules } = await rulesHere(ctx);
  const checkIn = await checkInMessages(ctx);
  const offers = await offerMessages(ctx);
  return {
    listings: listings.map((l) => ({ id: l.propertyId, title: l.title })),
    listing: chosen?.propertyId ?? null,
    language,
    messages: READY_MESSAGES.map((m): LibraryMessage => {
      const rule = already(rules, m.fits);
      const template = rule && byId.get(rule.templateId);
      const variants = template ? templates.filter((t) => t.name === template.name) : [];
      const text = pickVariant(variants, language) ?? template;
      const body = text?.body ?? readyMessage(language, m.key);
      return {
        key: m.key,
        on: rule?.enabled ?? false,
        rule: rule ? { id: rule.id, name: rule.name } : null,
        own: variants.some((v) => !isOurs(v, m.key)),
        languages: template ? variants.map((v) => v.locale) : [...AUTOPILOT_LANGUAGES],
        when: momentOf(rule ?? m),
        minNights: (rule ?? m).conditions?.minNights ?? null,
        pieces: previewText(body, chosen, { ...how, language: text?.locale ?? language }).pieces,
        gaps: gapsOf(body, listings, how),
      };
    }),
    others: {
      invite: checkIn.invite,
      remind: checkIn.remind,
      offersBefore: offers.arrival,
      offersLeaving: offers.departure,
    },
  };
}

const momentOf = ({ trigger, offsetDays, atLocalTime }: RuleMoment): RuleMoment => ({
  trigger,
  ...(offsetDays === undefined ? {} : { offsetDays }),
  ...(atLocalTime === undefined ? {} : { atLocalTime }),
});

const isOurs = (t: MessageTemplate, key: ReadyKey): boolean =>
  AUTOPILOT_LANGUAGES.some((l) => l === t.locale && t.body === readyMessage(l, key));

/** Switches one message on or off, or everything that is still off, under the names it is given. */
export async function setReadyMessages(
  ctx: ActorCtx,
  keys: readonly ReadyKey[],
  on: boolean,
  nameOf: (key: ReadyKey) => string,
): Promise<number> {
  const { repo, templates, rules } = await rulesHere(ctx);
  let changed = 0;
  for (const m of READY_MESSAGES) {
    if (!keys.includes(m.key)) continue;
    const rule = already(rules, m.fits);
    if (rule ? rule.enabled === on : !on) continue;
    changed++;
    if (rule) await repo.setRuleEnabled(rule.id, on);
    else
      await makeReady(ctx, repo, {
        template: nameOf(m.key),
        rule: nameOf(m.key),
        category: m.category,
        plan: m,
        body: (language) => readyMessage(language, m.key),
        // the same words from an earlier time; a text of that name about something else is not ours
        has: templates.filter((t) => t.name === nameOf(m.key) && isOurs(t, m.key)),
      });
  }
  return changed;
}

/** What a text in the editor would look like, before it is saved. */
export async function previewTemplate(
  ctx: ActorCtx,
  i: { body: string; language: string; listing: string | null },
) {
  const c = await container();
  const listings = await listingWords(ctx.tx);
  const l = listings.find((x) => x.propertyId === i.listing) ?? listings[0] ?? null;
  const how = {
    language: i.language,
    today: (await portfolioToday(ctx)).toString(),
    appUrl: baseUrl(c.config.NEXT_PUBLIC_APP_URL),
  };
  return {
    pieces: previewText(i.body, l, how).pieces,
    listing: l && { id: l.propertyId, title: l.title },
    gaps: gapsOf(i.body, listings, how),
    promotional: promotionalWarnings(i.body).length > 0,
  };
}

/** One message in all its languages, and what sends it. */
export interface TemplateGroup {
  name: string;
  variants: Array<MessageTemplate & { warnings: string[] }>;
  rules: Array<{ id: string; name: string; enabled: boolean }>;
}

/** The host's own texts, one line for a message however many languages it is written in. */
export async function templateDesk(ctx: ActorCtx): Promise<{
  groups: TemplateGroup[];
  listings: Array<{ id: string; title: string }>;
}> {
  const repo = new DrizzleMessagingRepository(ctx.tx, ctx.orgId, (await container()).crypto);
  const templates = await repo.listTemplates();
  const rules = await repo.listRules();
  const groups = new Map<string, TemplateGroup>();
  for (const t of templates) {
    const g = groups.get(t.name) ?? { name: t.name, variants: [], rules: [] };
    g.variants.push(t);
    groups.set(t.name, g);
  }
  // a rule names one text and sends its namesake in the guest's language
  for (const r of rules) {
    const name = templates.find((t) => t.id === r.templateId)?.name;
    if (name !== undefined)
      groups.get(name)!.rules.push({ id: r.id, name: r.name, enabled: r.enabled });
  }
  return {
    groups: [...groups.values()],
    listings: (await listingWords(ctx.tx)).map((l) => ({ id: l.propertyId, title: l.title })),
  };
}
