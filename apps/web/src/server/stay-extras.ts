import {
  groupStays,
  parseStayOffers,
  stayOfferProblems,
  type OfferMoment,
  type OfferStay,
  type OfferStayGroup,
  type StayExtraKind,
  type StayOfferSettings,
} from "@pms/core";
import {
  DrizzleBookingEngineRepository,
  DrizzleMessagingRepository,
  DrizzleStayExtraRepository,
  rawRows,
  sql,
  type StayExtraRow,
} from "@pms/db";
import {
  answerStayExtra,
  cancelStayExtra,
  extrasOpen,
  extraTotal,
  momentIn,
  openRequests,
  orderStayExtra,
  StayExtraError,
  stayExtras,
  type ExtraWish,
  type OpenRequest,
  type StayExtraDeps,
  type StayExtrasView,
  type StayOfferDeps,
} from "@pms/jobs";
import { OFFER_MESSAGES, type OfferMessage } from "../components/stay-extras-text";
import { container } from "./container";
import { HttpProblem } from "./errors";
import type { ActorCtx } from "./with-permission";

/** What `@pms/jobs` needs to take, answer and undo an extra (spec 10 §10.5a). */
export async function extraDeps(): Promise<StayExtraDeps & StayOfferDeps> {
  const c = await container();
  return { clock: c.clock, crypto: c.crypto, lock: c.lock, appUrl: c.config.NEXT_PUBLIC_APP_URL };
}

const STATUS = {
  not_found: 404,
  not_offered: 409,
  already: 409,
  answered: 409,
  several_rooms: 409,
  amount: 400,
} as const;

/** A rule that says no is an answer the page shows, not a crash. */
async function asProblem<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (e) {
    if (e instanceof StayExtraError) throw new HttpProblem(STATUS[e.code], e.code, e.message);
    throw e;
  }
}

export const EXTRAS_PREVIEW_STAYS = 8;
const PREVIEW_DAYS = 30;
export const EXTRAS_LOOK_BACK_DAYS = 90;
export const EXTRAS_SOLD_DAYS = 30;

export interface ExtrasListing {
  id: string;
  title: string;
  currency: string;
  checkInTime: string;
  checkOutTime: string;
  /** It has settings of its own. */
  own: boolean;
  /** How many of the host's own extras it sells. */
  extras: number;
}

export interface PreviewStay {
  bookingId: string;
  guest: string;
  propertyTitle: string;
  stay: OfferStay;
  moment: OfferMoment;
}

export interface ExtrasPage {
  listings: ExtrasListing[];
  /** The listing whose settings are open; null for every listing without its own. */
  listing: ExtrasListing | null;
  settings: StayOfferSettings;
  preview: PreviewStay[];
  back: OfferStayGroup[];
  requests: OpenRequest[];
  /** Nights agreed for a booking of a channel, whose dates the host still has to change there. */
  toChange: StayExtraRow[];
  sold: Array<{ kind: StayExtraKind; currency: string; count: number; minor: number }>;
  recent: StayExtraRow[];
  messages: Record<OfferMessage, { days: number; at: string; on: boolean } | null>;
}

export async function extrasPage(ctx: ActorCtx, listingId: string | null): Promise<ExtrasPage> {
  const deps = await extraDeps();
  const repo = new DrizzleStayExtraRepository(ctx.tx, ctx.orgId, deps.crypto);
  const [scope, rows] = [
    await repo.scope(),
    await rawRows<Omit<ExtrasListing, "own">>(
      ctx.tx,
      sql`select p.id, p.title, p.currency,
            coalesce(pol.check_in_time, '15:00') as "checkInTime", coalesce(pol.check_out_time, '11:00') as "checkOutTime",
            (select count(*)::int from extra e where e.property_id = p.id and e.active) as extras
          from property p
          left join lateral (select check_in_time, check_out_time from policy where property_id = p.id order by id limit 1) pol on true
          where p.archived_at is null order by p.title, p.id`,
    ),
  ];
  const listings = rows.map((l) => ({ ...l, own: scope.own.has(l.id) }));
  const listing = listings.find((l) => l.id === listingId) ?? null;
  const today = deps.clock.today("UTC").toString();
  const scoped = listing?.id ?? null;
  const upcoming = await repo.stays(
    await repo.upcoming(today, PREVIEW_DAYS, EXTRAS_PREVIEW_STAYS, scoped),
    14,
  );
  const names = await repo.firstNames(upcoming.flatMap((r) => (r.guestId ? [r.guestId] : [])));
  const past = await repo.stays(await repo.recent(today, EXTRAS_LOOK_BACK_DAYS, 1_000, scoped), 1);
  const since = deps.clock
    .now()
    .subtract({ hours: 24 * EXTRAS_SOLD_DAYS })
    .toString();
  return {
    listings,
    listing,
    settings: (listing && scope.own.get(listing.id)) ?? scope.portfolio,
    preview: upcoming.map((r) => ({
      bookingId: r.bookingId,
      guest: (r.guestId && names.get(r.guestId)) || "",
      propertyTitle: r.propertyTitle,
      stay: r.stay,
      moment: momentIn(deps.clock, r.timezone),
    })),
    back: groupStays(past.map((r) => r.stay)),
    requests: await openRequests(deps, ctx.tx, ctx.orgId),
    toChange: await repo.toChangeOnChannel(today),
    sold: await repo.sold(since),
    recent: await repo.since(since, 12),
    messages: await offerMessages(ctx),
  };
}

/** `null` saves what every listing without its own settings follows. */
export async function saveStayOffers(
  ctx: ActorCtx,
  propertyId: string | null,
  raw: unknown,
): Promise<void> {
  const settings = parseStayOffers(raw);
  const deps = await extraDeps();
  const repo = new DrizzleStayExtraRepository(ctx.tx, ctx.orgId, deps.crypto);
  const problems = stayOfferProblems(settings);
  if (problems.length > 0 || JSON.stringify(settings) !== JSON.stringify(raw))
    throw new HttpProblem(400, "invalid_settings", "These settings do not work", problems[0]);
  await repo.saveSettings(propertyId, settings, ctx.userId);
}

export async function clearStayOffers(ctx: ActorCtx, propertyId: string): Promise<void> {
  const deps = await extraDeps();
  await new DrizzleStayExtraRepository(ctx.tx, ctx.orgId, deps.crypto).clearSettings(propertyId);
}

// ---- telling guests by itself --------------------------------------------------------------

const OFFERS_VARIABLE = "{{stay.offers}}";

/** The rules that already send what a guest can add, by the moment they go out. */
async function offerRules(ctx: ActorCtx) {
  const repo = new DrizzleMessagingRepository(ctx.tx, ctx.orgId, (await container()).crypto);
  const templates = (await repo.listTemplates()).filter((t) => t.body.includes(OFFERS_VARIABLE));
  const rules = (await repo.listRules()).filter((r) =>
    templates.some((t) => t.id === r.templateId),
  );
  const of = (m: OfferMessage) =>
    rules.find((r) => r.trigger === OFFER_MESSAGES[m].trigger && r.enabled) ??
    rules.find((r) => r.trigger === OFFER_MESSAGES[m].trigger);
  return { repo, templates, of };
}

async function offerMessages(ctx: ActorCtx): Promise<ExtrasPage["messages"]> {
  const { of } = await offerRules(ctx);
  const read = (m: OfferMessage) => {
    const r = of(m);
    return r
      ? {
          days: Math.abs(r.offsetDays ?? OFFER_MESSAGES[m].offsetDays),
          at: r.atLocalTime ?? OFFER_MESSAGES[m].atLocalTime,
          on: r.enabled,
        }
      : null;
  };
  return { arrival: read("arrival"), departure: read("departure") };
}

/**
 * One switch instead of a template and a rule: the first time they are made, with nothing but
 * the guest's name around the offers, so that every guest reads it in their own language.
 */
export async function setOfferMessage(
  ctx: ActorCtx,
  which: OfferMessage,
  on: boolean,
  text: { template: string; rule: string },
): Promise<void> {
  const { repo, templates, of } = await offerRules(ctx);
  const rule = of(which);
  if (rule) return repo.setRuleEnabled(rule.id, on);
  if (!on) return;
  const templateId =
    templates[0]?.id ??
    (await repo.saveTemplate({
      name: text.template,
      category: "upsell",
      locale: ctx.locale,
      channelScope: null,
      body: `{{guest.first_name}},\n\n${OFFERS_VARIABLE}\n\n{{property.name}}`,
      warnings: [],
      createdBy: ctx.userId,
    }));
  // a rule is saved switched off: this switch is what turns it on
  const id = await repo.saveRule({
    name: text.rule,
    ...OFFER_MESSAGES[which],
    conditions: {},
    templateId,
    quietFrom: null,
    quietTo: null,
    createdBy: ctx.userId,
  });
  await repo.setRuleEnabled(id, true);
}

// ---- one stay ------------------------------------------------------------------------------

export interface StayExtrasPanel {
  bookingId: string;
  propertyId: string;
  currency: string;
  channel: string | null;
  open: boolean;
  offers: StayExtrasView["offers"];
  orders: StayExtraRow[];
  requests: OpenRequest[];
  own: Array<{ id: string; name: string; totalMinor: number }>;
}

/** What was added to a stay and what the team could still give, for the reservation and the inbox. */
export async function stayExtrasPanel(
  ctx: ActorCtx,
  bookingId: string,
): Promise<StayExtrasPanel | null> {
  const deps = await extraDeps();
  const view = await stayExtras(deps, ctx.tx, ctx.orgId, bookingId, "team");
  if (!view) return null;
  const { propertyId, stay } = view.row;
  const open = extrasOpen(view);
  const own = open
    ? await new DrizzleBookingEngineRepository(ctx.tx, ctx.orgId, deps.crypto).extras(propertyId)
    : [];
  return {
    bookingId,
    propertyId,
    currency: stay.currency,
    channel: stay.channel,
    open: stay.status !== "cancelled" && !stay.left && view.moment.today <= stay.departureDate,
    offers: view.offers,
    orders: view.extras,
    requests: await openRequests(deps, ctx.tx, ctx.orgId, bookingId),
    own: own
      .filter((e) => e.active)
      .map((e) => ({ id: e.id, name: e.name, totalMinor: extraTotal(e, view.row, 1).minor })),
  };
}

/** The order is of this property: a permission on one listing opens no other. */
async function ownOrder(ctx: ActorCtx, id: string, propertyId: string): Promise<StayExtraRow> {
  const deps = await extraDeps();
  const row = await new DrizzleStayExtraRepository(ctx.tx, ctx.orgId, deps.crypto).get(id);
  if (!row || row.propertyId !== propertyId)
    throw new HttpProblem(404, "not_found", "Request not found in this property");
  return row;
}

export async function answerExtra(
  ctx: ActorCtx,
  i: { propertyId: string; id: string; yes: boolean; tellGuest?: boolean },
): Promise<StayExtraRow> {
  await ownOrder(ctx, i.id, i.propertyId);
  const deps = await extraDeps();
  return asProblem(() =>
    answerStayExtra(deps, ctx.tx, ctx.orgId, {
      id: i.id,
      yes: i.yes,
      userId: ctx.userId,
      ...(i.tellGuest === undefined ? {} : { tellGuest: i.tellGuest }),
    }),
  );
}

export async function cancelExtra(
  ctx: ActorCtx,
  i: { propertyId: string; id: string; tellGuest?: boolean },
): Promise<StayExtraRow> {
  await ownOrder(ctx, i.id, i.propertyId);
  const deps = await extraDeps();
  return asProblem(() =>
    cancelStayExtra(deps, ctx.tx, ctx.orgId, {
      id: i.id,
      userId: ctx.userId,
      ...(i.tellGuest === undefined ? {} : { tellGuest: i.tellGuest }),
    }),
  );
}

/** Something the team agreed with the guest, at the price it names or the usual one. */
export async function giveExtra(
  ctx: ActorCtx,
  i: {
    propertyId: string;
    bookingId: string;
    wish: ExtraWish;
    amountMinor: number | null;
    tellGuest: boolean;
    source?: "staff" | "api";
  },
): Promise<StayExtraRow> {
  const [b] = await rawRows<{ property_id: string | null }>(
    ctx.tx,
    sql`select property_id from booking where id = ${i.bookingId}`,
  );
  if (b?.property_id !== i.propertyId)
    throw new HttpProblem(404, "not_found", "Reservation not found in this property");
  const deps = await extraDeps();
  const { id } = await asProblem(() =>
    orderStayExtra(deps, ctx.tx, ctx.orgId, {
      bookingId: i.bookingId,
      wish: i.wish,
      source: i.source ?? "staff",
      userId: ctx.userId,
      amountMinor: i.amountMinor,
      tellGuest: i.tellGuest,
    }),
  );
  return ownOrder(ctx, id, i.propertyId);
}
