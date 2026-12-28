import {
  authorityOf,
  EMPTY_ESTABLISHMENT,
  establishmentFields,
  establishmentProblems,
  parseCheckIn,
  parseEstablishment,
  AUTOPILOT_LANGUAGES,
  type Authority,
  type AutomationRule,
  type CheckInSettings,
  type Establishment,
  type EstablishmentField,
  type RulesValues,
} from "@pms/core";
import { rawRows, sql } from "@pms/db";
import {
  CHECK_IN_MESSAGES,
  checkInMessage,
  checkInRepo,
  followCheckInSettings,
  rulesSample,
  type CheckInMessage,
} from "@pms/jobs";
import { checkInDeps } from "./check-in-desk";
import { HttpProblem } from "./errors";
import {
  already,
  asReady,
  makeReady,
  messagesWith,
  type ReadyMessage,
  type TimedPlan,
} from "./ready-messages";
import type { ActorCtx } from "./with-permission";
import { portfolioToday } from "./today";

/** What the online check-in asks for, and the numbers the authorities gave (spec 10 §10.6a). */
export interface SetupListing {
  id: string;
  title: string;
  country: string | null;
  authority: Authority | null;
  /** It has settings of its own. */
  own: boolean;
  /** Its guests are to be reported. */
  register: boolean;
  /** What the authority calls it, or what we could fill in from the listing. */
  numbers: Establishment;
  /** The numbers were saved before, and the ones that cannot be right. */
  saved: boolean;
  problems: readonly EstablishmentField[];
}

export interface CheckInSetup {
  /** The first day of arrival that counts when the host switches the registration on now. */
  today: string;
  listings: SetupListing[];
  /** The listing whose settings are open; null for every listing without its own. */
  listing: SetupListing | null;
  settings: CheckInSettings;
  /** The variables of the rules as the next guest would read them, by language. */
  sample: Readonly<Record<string, RulesValues>> | null;
  messages: CheckInMessages;
  /** Some listing takes bookings from Airbnb, which has rules of its own about all this. */
  onAirbnb: boolean;
}

interface ListingFacts {
  id: string;
  title: string;
  address: Record<string, unknown> | null;
  phone: string | null;
}

export async function checkInSetup(ctx: ActorCtx, listingId: string | null): Promise<CheckInSetup> {
  const deps = await checkInDeps();
  const repo = checkInRepo(deps, ctx.tx, ctx.orgId);
  const scope = await repo.scope();
  const numbers = await repo.establishments();
  const places = await repo.places();
  const facts = new Map(
    (
      await rawRows<ListingFacts>(
        ctx.tx,
        sql`select id, title, address, coalesce(settings->'content'->>'phone', settings->>'contact_phone') as phone
            from property where archived_at is null`,
      )
    ).map((f) => [f.id, f]),
  );
  const [me] = await rawRows<{ name: string | null; email: string | null }>(
    ctx.tx,
    sql`select name, email from "user" where id = ${ctx.userId}`,
  );
  const listings = places.map((p): SetupListing => {
    const authority = authorityOf(p.country);
    const saved = numbers.get(p.id);
    const start = saved ?? firstNumbers(authority, facts.get(p.id), me);
    return {
      id: p.id,
      title: p.title,
      country: p.country,
      authority,
      own: scope.own.has(p.id),
      register: (scope.own.get(p.id) ?? scope.portfolio).register,
      numbers: start,
      saved: saved !== undefined,
      problems: authority === null ? [] : establishmentProblems(authority, start),
    };
  });
  const listing = listings.find((l) => l.id === listingId) ?? null;
  const settings = (listing && scope.own.get(listing.id)) ?? scope.portfolio;
  const [airbnb] = await rawRows<{ there: boolean }>(
    ctx.tx,
    sql`select exists (select 1 from booking where org_id = ${ctx.orgId} and ota_name ilike '%airbnb%')
            or exists (select 1 from channel_connection where org_id = ${ctx.orgId} and adapter_code ilike '%airbnb%' and archived_at is null) as there`,
  );
  return {
    today: (await portfolioToday(ctx)).toString(),
    listings,
    listing,
    settings,
    sample: await rulesSample(deps, ctx.tx, ctx.orgId, listing?.id ?? null, [
      ...new Set([...AUTOPILOT_LANGUAGES, ...Object.keys(settings.rules.texts)]),
    ]),
    messages: await checkInMessages(ctx),
    onAirbnb: airbnb?.there === true,
  };
}

/** What the listing and whoever is signed in already say, so that only the numbers are typed. */
function firstNumbers(
  authority: Authority | null,
  l: ListingFacts | undefined,
  me: { name: string | null; email: string | null } | undefined,
): Establishment {
  if (authority !== "siba" || !l) return EMPTY_ESTABLISHMENT;
  const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
  return parseEstablishment({
    name: l.title,
    address: text(l.address?.street),
    locality: text(l.address?.city),
    postalCode: text(l.address?.postcode),
    phone: text(l.phone),
    contact: text(me?.name),
    email: text(me?.email),
  });
}

/** `null` saves what every listing without its own settings follows. */
export async function saveCheckIn(
  ctx: ActorCtx,
  propertyId: string | null,
  raw: unknown,
): Promise<void> {
  const asked = parseCheckIn(raw);
  const deps = await checkInDeps();
  const repo = checkInRepo(deps, ctx.tx, ctx.orgId);
  const before = (await repo.scope()).portfolio;
  // whoever came before today was reported some other way, unless the host names an earlier day
  const from = asked.registerFrom ?? (await portfolioToday(ctx)).toString();
  const settings = { ...asked, registerFrom: asked.register ? from : null };
  await repo.saveSettings(propertyId, settings, ctx.userId);
  await followCheckInSettings(deps, ctx.tx, ctx.orgId);
  if (propertyId === null && before.holdCode !== settings.holdCode)
    await retell(ctx, settings.holdCode);
}

/** A listing follows the others again. */
export async function clearCheckIn(ctx: ActorCtx, propertyId: string): Promise<void> {
  const deps = await checkInDeps();
  await checkInRepo(deps, ctx.tx, ctx.orgId).clearSettings(propertyId);
  await followCheckInSettings(deps, ctx.tx, ctx.orgId);
}

/** Saves the numbers of a listing, unless one of them cannot be what the authority gave out. */
export async function saveNumbers(
  ctx: ActorCtx,
  propertyId: string,
  raw: unknown,
): Promise<readonly EstablishmentField[]> {
  const deps = await checkInDeps();
  const repo = checkInRepo(deps, ctx.tx, ctx.orgId);
  const place = (await repo.places()).find((p) => p.id === propertyId);
  const authority = authorityOf(place?.country ?? null);
  if (authority === null || establishmentFields(authority).length === 0)
    throw new HttpProblem(409, "no_numbers", "This listing's country gives out no numbers");
  const numbers = parseEstablishment(raw);
  const problems = establishmentProblems(authority, numbers);
  if (problems.length === 0) await repo.saveEstablishment(propertyId, numbers, ctx.userId);
  return problems;
}

// ---- asking by itself ------------------------------------------------------------------------

const LINK = "{{stay.check_in}}";
export const CHECK_IN_PLANS: Readonly<Record<CheckInMessage, TimedPlan>> = {
  invite: {
    trigger: "before_arrival",
    offsetDays: 7,
    atLocalTime: "10:00",
    conditions: { checkIn: "open" },
  },
  remind: {
    trigger: "before_arrival",
    offsetDays: 1,
    atLocalTime: "10:00",
    conditions: { checkIn: "open" },
  },
};
export type CheckInMessages = Record<CheckInMessage, ReadyMessage | null>;

/** A reminder goes out in the last two days, an invitation before that. */
const fits =
  (which: CheckInMessage) =>
  (r: AutomationRule): boolean =>
    r.trigger === "before_arrival" && Math.abs(r.offsetDays ?? 1) <= 2 === (which === "remind");

export async function checkInMessages(ctx: ActorCtx): Promise<CheckInMessages> {
  const { rules } = await messagesWith(ctx, LINK);
  const read = (which: CheckInMessage) =>
    asReady(already(rules, fits(which)), CHECK_IN_PLANS[which]);
  return { invite: read("invite"), remind: read("remind") };
}

export async function setCheckInMessage(
  ctx: ActorCtx,
  which: CheckInMessage,
  on: boolean,
  names: { template: string; rule: string },
): Promise<void> {
  const { repo, rules, templates } = await messagesWith(ctx, LINK);
  const rule = already(rules, fits(which));
  if (rule) return repo.setRuleEnabled(rule.id, on);
  if (!on) return;
  const deps = await checkInDeps();
  const { holdCode } = (await checkInRepo(deps, ctx.tx, ctx.orgId).scope()).portfolio;
  await makeReady(ctx, repo, {
    ...names,
    category: "arrival",
    plan: CHECK_IN_PLANS[which],
    body: (language) => checkInMessage(language, which, holdCode),
    has: templates,
  });
}

/** Our own words about the door code follow the setting; a text the host changed stays theirs. */
async function retell(ctx: ActorCtx, holdCode: boolean): Promise<void> {
  const { repo, templates } = await messagesWith(ctx, LINK);
  const now = new Map(
    AUTOPILOT_LANGUAGES.flatMap((language) =>
      CHECK_IN_MESSAGES.map((which) => [
        checkInMessage(language, which, !holdCode),
        checkInMessage(language, which, holdCode),
      ]),
    ) as Array<[string, string]>,
  );
  for (const t of templates) {
    const body = now.get(t.body);
    if (body !== undefined) await repo.saveTemplate({ ...t, body, createdBy: ctx.userId });
  }
}
