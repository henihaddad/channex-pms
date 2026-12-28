import {
  AUTOPILOT_LANGUAGES,
  DEFAULT_AUTOPILOT,
  DEFAULT_CHECK_IN,
  DEFAULT_SMART_PRICING,
  EMPTY_ESTABLISHMENT,
  Id,
  NEW_BRIEF,
  STARTER_RULES,
  type AutomationRule,
  type AutomationTrigger,
  type AutopilotLanguage,
} from "@pms/core";
import {
  asSystem,
  DrizzleAutopilotRepository,
  DrizzleBookingEngineRepository,
  DrizzleBriefRepository,
  DrizzleCheckInRepository,
  DrizzleCleaningRepository,
  DrizzleMessagingRepository,
  DrizzlePaymentRuleRepository,
  DrizzleSmartPricingRepository,
  DrizzleStayExtraRepository,
  type Tx,
} from "@pms/db";
import {
  checkInMessage,
  learnSmartPricing,
  offerMessage,
  READY_MESSAGES,
  readyMessage,
  runSmartPricing,
  setHomeCleaning,
  type ReadyKey,
} from "@pms/jobs";
import { SHOWCASE_CLEANERS, SHOWCASE_WAYS_IN } from "./showcase-data.js";
import { dayFrom, type Kit } from "./showcase-kit.js";

/**
 * Everything a host would switch on in an afternoon, so that every screen of the showcase has
 * something to say. All of it goes through the code the console uses. Smart pricing is not among
 * it: it learns from what was sold, so it comes once the numbers of the past are there.
 */
export async function switchEverythingOn(k: Kit): Promise<void> {
  await asSystem(k.db, k.orgId, async (tx) => {
    await autopilot(k, tx);
    await extras(k, tx);
    await checkIn(k, tx);
    await messages(k, tx);
    await paymentRules(k, tx);
    await brief(k, tx);
    await promoCode(k, tx);
  });
}

/** It answers by itself after ten minutes: long enough to be seen, and to be stopped. */
const autopilot = (k: Kit, tx: Tx) =>
  new DrizzleAutopilotRepository(tx, k.orgId, k.crypto).saveSettings(
    null,
    { ...DEFAULT_AUTOPILOT, mode: "send", waitMinutes: 10 },
    k.owner.id,
  );

/** Earlier hours and free nights are agreed at once; leaving later is for a person to answer. */
const extras = (k: Kit, tx: Tx) =>
  new DrizzleStayExtraRepository(tx, k.orgId, k.crypto).saveSettings(
    null,
    {
      early: {
        mode: "instant",
        limit: "11:00",
        price: { kind: "share", bps: 1_000 },
        opensDays: 10,
      },
      late: { mode: "ask", limit: "15:00", price: { kind: "share", bps: 1_000 }, opensDays: 14 },
      night: { mode: "instant", discountBps: 1_500, maxNights: 3, opensDays: 14 },
      cleanMinutes: 120,
    },
    k.owner.id,
  );

/** The days of arrival the register starts with: a few before today, so that there is a file to send. */
export const REGISTER_SINCE_DAYS = 5;

async function checkIn(k: Kit, tx: Tx): Promise<void> {
  const repo = new DrizzleCheckInRepository(tx, k.orgId, k.crypto);
  await repo.saveSettings(
    null,
    {
      ...DEFAULT_CHECK_IN,
      register: true,
      registerFrom: dayFrom(k, -REGISTER_SINCE_DAYS),
      rules: { ask: true, draw: true, texts: { ...STARTER_RULES } },
      holdCode: true,
    },
    k.owner.id,
  );
  let unit = 0;
  for (const l of k.listings)
    await repo.saveEstablishment(
      l.id,
      {
        ...EMPTY_ESTABLISHMENT,
        // the number a Portuguese shop writes for a customer without one: it belongs to nobody
        nif: "999999990",
        unit: String(++unit),
        name: l.spec.title,
        address: l.spec.street,
        locality: l.spec.city,
        postalCode: l.spec.postcode,
        phone: "+351 210 000 000",
        contact: "Ana Martins",
        email: "stay@casaatlantico.example",
      },
      k.owner.id,
    );
}

/** The names the console gives them (`readyMessages.names`), so that its page knows them again. */
const NAMES: Readonly<Record<ReadyKey, string>> = {
  booked: "Thank you for booking",
  arriving: "Before you arrive",
  door: "Your way in",
  settled: "Is everything all right?",
  long: "Halfway through a long stay",
  leaving: "Before you leave",
  goodbye: "Thank you, and a review",
  cancelled: "Your booking is cancelled",
};

async function messages(k: Kit, tx: Tx): Promise<void> {
  const repo = new DrizzleMessagingRepository(tx, k.orgId, k.crypto);
  const text = async (
    name: string,
    category: string,
    body: (language: AutopilotLanguage) => string,
  ): Promise<string> => {
    let english = "";
    for (const locale of AUTOPILOT_LANGUAGES) {
      const id = await repo.saveTemplate({
        name,
        category,
        locale,
        channelScope: null,
        body: body(locale),
        warnings: [],
        createdBy: k.owner.id,
      });
      if (locale === "en") english = id;
    }
    return english;
  };
  const rule = async (
    name: string,
    templateId: string,
    plan: {
      trigger: AutomationTrigger;
      offsetDays?: number;
      atLocalTime?: string;
      conditions?: AutomationRule["conditions"];
    },
  ) => {
    const id = await repo.saveRule({
      name,
      trigger: plan.trigger,
      offsetDays: plan.offsetDays ?? null,
      atLocalTime: plan.atLocalTime ?? null,
      conditions: plan.conditions ?? {},
      templateId,
      quietFrom: null,
      quietTo: null,
      createdBy: k.owner.id,
    });
    await repo.setRuleEnabled(id, true);
  };

  for (const m of READY_MESSAGES)
    await rule(
      NAMES[m.key],
      await text(NAMES[m.key], m.category, (l) => readyMessage(l, m.key)),
      m,
    );
  for (const [which, name, when, offsetDays] of [
    ["invite", "Online check-in: invitation", "Online check-in, a week before", 7],
    ["remind", "Online check-in: reminder", "Online check-in, the day before", 1],
  ] as const)
    await rule(when, await text(name, "arrival", (l) => checkInMessage(l, which, true)), {
      trigger: "before_arrival",
      offsetDays,
      atLocalTime: "10:00",
      conditions: { checkIn: "open" },
    });
  const offers = await text("What guests can add", "upsell", offerMessage);
  await rule("Extras, before arrival", offers, {
    trigger: "before_arrival",
    offsetDays: 3,
    atLocalTime: "10:00",
  });
  await rule("Extras, before departure", offers, {
    trigger: "before_departure",
    offsetDays: 1,
    atLocalTime: "17:00",
  });
}

/** What a direct guest pays, and when: the instalments of the stays are made from these. */
async function paymentRules(k: Kit, tx: Tx): Promise<void> {
  const repo = new DrizzlePaymentRuleRepository(tx, k.orgId);
  const direct = { propertyIds: [], channels: ["direct"], enabled: true };
  await repo.saveRule({
    ...direct,
    id: Id.next(),
    name: "Deposit",
    trigger: "confirmation",
    offsetDays: 0,
    amount: { kind: "percent", percentBps: 3_000 },
    position: 10,
  });
  await repo.saveRule({
    ...direct,
    id: Id.next(),
    name: "Rest of the stay",
    trigger: "before_arrival",
    offsetDays: 14,
    amount: { kind: "remainder" },
    position: 20,
  });
}

const brief = (k: Kit, tx: Tx) =>
  new DrizzleBriefRepository(tx, k.orgId).save(k.owner.id, {
    ...NEW_BRIEF,
    enabled: true,
    timezone: "Europe/Lisbon",
  });

const promoCode = (k: Kit, tx: Tx) =>
  new DrizzleBookingEngineRepository(tx, k.orgId, k.crypto).savePromo({
    propertyId: null,
    code: "COMEBACK10",
    kind: "percent",
    value: 10,
    validFrom: null,
    validTo: null,
    stayFrom: null,
    stayTo: null,
    minNights: null,
    maxUses: null,
    singleUse: false,
    active: true,
    createdBy: k.owner.id,
  });

/** Suggested for every listing that has sold enough to learn from; nothing is changed by itself. */
export async function suggestPrices(k: Kit): Promise<void> {
  await asSystem(k.db, k.orgId, async (tx) => {
    const repo = new DrizzleSmartPricingRepository(tx, k.orgId);
    for (const plan of await repo.plans()) {
      const learned = await learnSmartPricing(tx, k.orgId, plan, k.today.toString());
      if (!learned) continue;
      const { baseMinor, minMinor, maxMinor, monthBps, weekdayBps } = learned;
      await repo.save({
        ratePlanId: plan.ratePlanId,
        propertyId: plan.propertyId,
        settings: {
          ...DEFAULT_SMART_PRICING,
          baseMinor,
          minMinor,
          maxMinor,
          monthBps,
          weekdayBps,
          mode: "suggest",
        },
        userId: k.owner.id,
        nowIso: k.nowIso,
      });
    }
  });
  await runSmartPricing(k, k.orgId);
}

/**
 * Who cleans which home as a rule. Two of them have no account: they work from a link, in their
 * own language. Comes before the cleans are planned, so that each finds its cleaner by itself.
 */
export async function hireCleaners(k: Kit): Promise<void> {
  await asSystem(k.db, k.orgId, async (tx) => {
    const repo = new DrizzleCleaningRepository(tx, k.orgId, k.crypto);
    const who: Record<string, string> = {};
    for (const c of SHOWCASE_CLEANERS)
      who[c.key] = await repo.create({
        name: c.name,
        email: c.email,
        phone: c.phone,
        language: c.language,
        createdBy: k.owner.id,
      });
    for (const l of k.listings) {
      const { by, access } = SHOWCASE_WAYS_IN[l.spec.key] ?? { by: null, access: null };
      await setHomeCleaning(k, tx, k.orgId, {
        propertyId: l.id,
        assigneeId: by === null ? null : (who[by] ?? k.team[by]?.id ?? null),
        access,
        by: k.owner.id,
      });
    }
  });
}
