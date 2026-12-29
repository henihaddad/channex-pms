import {
  Id,
  localToInstant,
  type AgreementTerms,
  type LocalDate,
  type StatementExpense,
} from "@pms/core";
import {
  chunks,
  DrizzleMessagingRepository,
  DrizzleOwnerRepository,
  schema,
  sql,
  type Tx,
} from "@pms/db";
import { generateStatement, initiatePayout, sendStatement } from "@pms/jobs";
import type { WebContainer } from "../container";
import { settled } from "./settled";
import type { PlacedProperty } from "./stays";
import type { Team } from "./team";

const ZONE = "Europe/Lisbon";

/** Who owns what, and what the host keeps of it. */
const OWNERS: ReadonlyArray<{
  name: string;
  type: "individual" | "company";
  email: string;
  places: readonly string[];
  rateBps: number;
}> = [
  {
    ...{ name: "Teresa Almeida", type: "individual", email: "teresa.almeida@example.com" },
    ...{ places: ["belem", "sintra"], rateBps: 2_000 },
  },
  {
    ...{ name: "Atlântico Homes Lda", type: "company", rateBps: 1_800 },
    ...{ email: "contas@atlantico-homes.example.com", places: ["cascais", "ericeira"] },
  },
  {
    ...{ name: "João Pinheiro", type: "individual", email: "joao.pinheiro@example.com" },
    ...{ places: ["ribeira"], rateBps: 2_200 },
  },
];
const OWNED: ReadonlySet<string> = new Set(OWNERS.flatMap((o) => o.places));
/** Whether somebody else owns it, and pays for what is repaired there. */
export const isOwned = (key: string): boolean => OWNED.has(key);

/** The agreements hold since the month so many back. */
const SINCE_MONTHS = 13;
const terms = (
  today: LocalDate,
  rateBps: number,
): Omit<AgreementTerms, "id" | "version" | "ownerId" | "propertyId"> => ({
  unitIds: null,
  model: { kind: "commission_pct", rateBps },
  commissionBasis: "net_of_ota_commission",
  deductibles: {
    maintenance: { kind: "at_cost" },
    consumables: { kind: "marked_up", markupBps: 1_000 },
  },
  cleaningFees: { kind: "kept" },
  ownerStays: { kind: "at_cost", nightlyMinor: 4_500 },
  ownerStayAllowanceNights: 21,
  payout: { frequency: "monthly", dayOfMonth: 5, minimumMinor: 5_000, holdBackBps: 0 },
  vat: { onFee: true, rateBps: 2_300 },
  currency: "EUR",
  effectiveFrom: firstOf(today, SINCE_MONTHS),
  effectiveTo: null,
});

/** The first day of the month so many months back. */
function firstOf(today: LocalDate, back: number): string {
  let first = today.minusDays(today.day - 1);
  for (let i = 0; i < back; i++) first = first.minusDays(first.minusDays(1).day);
  return first.toString();
}

/** What every place costs month after month, by how many sleep there. */
const EVERY_MONTH: ReadonlyArray<{
  day: number;
  category: StatementExpense["category"];
  vendor: string;
  description: string;
  minor: number;
  perSleeper: number;
}> = [
  {
    ...{ day: 4, category: "consumables", vendor: "Makro" },
    ...{ description: "Coffee, soap and paper for the month", minor: 1_260, perSleeper: 600 },
  },
  {
    ...{ day: 19, category: "linen", vendor: "Lavandaria Mar" },
    ...{ description: "Laundry", minor: 2_400, perSleeper: 1_150 },
  },
];
/** Two that wait for somebody to say yes. */
const WAITING: ReadonlyArray<{
  place: string;
  daysAgo: number;
  category: StatementExpense["category"];
  vendor: string;
  description: string;
  minor: number;
  by: keyof Team;
}> = [
  {
    ...{ place: "ericeira", daysAgo: 6, category: "linen", vendor: "Lavandaria Mar" },
    ...{ description: "New sheets, four beds", minor: 18_400, by: "sofia" },
  },
  {
    ...{ place: "largo", daysAgo: 2, category: "other", vendor: "Chaves do Cais" },
    ...{ description: "New cylinder for the front door, seven keys", minor: 14_350, by: "miguel" },
  },
];

interface Business {
  orgId: string;
  userId: string;
  today: LocalDate;
  nowMs: number;
  /** So many days back the sample goes: there is no statement of what was before. */
  pastDays: number;
  team: Team;
}

/** The owners of five places, with what the host agreed with each of them. */
export async function seedOwners(
  c: Pick<WebContainer, "crypto">,
  tx: Tx,
  places: readonly PlacedProperty[],
  { orgId, userId, today }: Pick<Business, "orgId" | "userId" | "today">,
): Promise<void> {
  const repo = new DrizzleOwnerRepository(tx, orgId, c.crypto);
  for (const { places: theirs, rateBps, ...who } of OWNERS) {
    const { id: ownerId } = await repo.createOwner({
      ...{ ...who, phone: null, address: {}, taxId: null, locale: "en", notes: null },
    });
    await repo.setPayoutDetails(ownerId, "PT50000201231234567890154");
    for (const p of places.filter((x) => theirs.includes(x.key)))
      await repo.saveAgreement({
        ...{ ...terms(today, rateBps), ownerId, propertyId: p.id, createdBy: userId },
      });
  }
  // agreed on a few days before the first month it holds for
  const agreed = sql`(${firstOf(today, SINCE_MONTHS)}::date - 6 + time '15:40') at time zone ${ZONE}`;
  await tx.execute(sql`update owner set created_at = ${agreed} where org_id = ${orgId}`);
  await tx.execute(sql`update owner_agreement set created_at = ${agreed} where org_id = ${orgId}`);
}

/** What an expense says of the file that came with it. */
const receipt = (vendor: string, date: string): string =>
  `data:application/pdf;name=${vendor.toLowerCase().replaceAll(" ", "-")}-${date}.pdf;len=48213`;

/** A year of soap, paper and laundry, and two invoices nobody has looked at yet. */
export async function seedExpenses(
  tx: Tx,
  places: readonly PlacedProperty[],
  { orgId, userId, today, team, pastDays }: Business,
): Promise<void> {
  const since = today.minusDays(pastDays).toString();
  const usual = Array.from({ length: 13 }, (_, back) => firstOf(today, back)).flatMap((month, k) =>
    places.flatMap((p, i) =>
      EVERY_MONTH.map(({ day, minor, perSleeper, ...e }) => {
        const guests = p.roomTypes.reduce((n, r) => n + r.sleeps * r.units.length, 0);
        return {
          ...{ ...e, date: `${month.slice(0, 8)}${String(day + (i % 3)).padStart(2, "0")}` },
          // not the same amount every month
          ...{
            propertyId: p.id,
            amountMinor: minor + perSleeper * guests + ((k * 37 + i * 53) % 9) * 45,
          },
          // the laundry is paid out of what guests pay for the clean
          ...{ rebillable: isOwned(p.key) && e.category !== "linen" },
          ...{ state: "approved", submittedBy: team.miguel, approvedBy: userId },
        };
      }),
    ),
  );
  const waiting = WAITING.flatMap(({ place, daysAgo, minor, by, ...e }) =>
    places
      .filter((p) => p.key === place)
      .map((p) => ({
        ...{ ...e, propertyId: p.id, date: today.minusDays(daysAgo).toString() },
        ...{ amountMinor: minor, rebillable: isOwned(place) },
        ...{ state: "submitted", submittedBy: team[by] },
      })),
  );
  const rows = [...usual, ...waiting]
    .filter((e) => e.date >= since && e.date <= today.toString())
    .map((e, i) => ({
      ...{ ...e, id: Id.next(), orgId, currency: "EUR", createdAt: `${e.date}T17:30:00Z` },
      ...(e.state === "approved" ? { approvedAt: `${e.date}T18:10:00Z` } : {}),
      // one in twelve came without
      ...(i % 12 === 7 ? {} : { receiptRef: receipt(e.vendor, e.date) }),
    }));
  for (const some of chunks(rows)) await tx.insert(schema.ownerExpense).values(some);
}

const QUESTION =
  "The management fee is higher than the month before. Could you show me what it is worked out from?";

/** So many months of statements there are; those before the last month are paid. */
const MONTHS = 6;
/** How far the last month has come at each place. */
type Reached = "draft" | "approved" | "sent" | "ordered";
const LAST_MONTH: Readonly<Record<string, Reached>> = {
  // more than one person may pay out alone: it waits for a second one
  belem: "ordered",
  ...{ sintra: "sent", cascais: "approved", ericeira: "draft", ribeira: "draft" },
};
/** From this amount on somebody else has to agree. */
const FOUR_EYES_MINOR = 100_000;

/**
 * The statements of the last half year, made by what makes them every month: the older ones were
 * sent and paid, the last month is where a host stands in the days after it.
 */
export async function seedStatements(
  c: WebContainer,
  tx: Tx,
  places: readonly PlacedProperty[],
  { orgId, userId, today, nowMs, team, pastDays }: Business,
): Promise<void> {
  await tx.execute(
    sql`update organization set settings = settings || jsonb_build_object('payout_four_eyes_minor', ${FOUR_EYES_MINOR}::int) where id = ${orgId}`,
  );
  const deps = { ...c, db: c.db.db };
  const repo = new DrizzleOwnerRepository(tx, orgId, c.crypto);
  const since = today.minusDays(pastDays).toString();
  for (let back = MONTHS; back > 0; back--) {
    const period = { from: firstOf(today, back), to: firstOf(today, back - 1) };
    if (period.from < since) continue;
    for (const { agreementKey, propertyId } of await repo.agreementKeysActive(period)) {
      const made = await generateStatement(deps, orgId, agreementKey, period, (fn) => fn(tx));
      const key = places.find((p) => p.id === propertyId)!.key;
      const reached = back > 1 ? "paid" : LAST_MONTH[key];
      if (!made || !reached || reached === "draft") continue;
      await repo.approve(made.id, userId);
      if (reached === "approved") continue;
      await sendStatement(deps, orgId, made.id, (fn) => fn(tx));
      const payable = Number((await repo.statement(made.id))!.totals.payable ?? 0);
      if (reached === "sent" || payable <= 0) continue;
      const reference = `SEPA ${period.from.slice(0, 7)}`;
      const { payoutId, awaitingApproval } = await initiatePayout(tx, orgId, c.crypto, {
        ...{ statementId: made.id, method: "manual", initiatedBy: team.miguel },
        ...{ reference, providerKind: "manual" },
      });
      if (reached === "ordered") continue;
      if (awaitingApproval) await repo.approvePayout(payoutId, userId);
      await repo.updatePayout(payoutId, { state: "paid", providerRef: reference });
    }
  }
  await settled(tx, orgId, "account.mail");
  await onTheirDays(tx, orgId);
  const asked = places.find((p) => LAST_MONTH[p.key] === "sent")?.id;
  await seedQuestion(c, tx, { orgId, today, nowMs }, asked);
}

/** The owner has seen the statement that waits for its payout, and asks about it (spec 17 §17.6). */
async function seedQuestion(
  c: Pick<WebContainer, "crypto">,
  tx: Tx,
  { orgId, today, nowMs }: Pick<Business, "orgId" | "today" | "nowMs">,
  propertyId: string | undefined,
): Promise<void> {
  const repo = new DrizzleOwnerRepository(tx, orgId, c.crypto);
  const last = (await repo.statements({ state: "sent" })).find((s) => s.propertyId === propertyId);
  if (!last) return;
  const yesterday = localToInstant(today.minusDays(1).toString(), "18:20", ZONE);
  const sentAt = new Date(Math.min(yesterday, nowMs)).toISOString();
  const messages = new DrizzleMessagingRepository(tx, orgId, c.crypto);
  const { threadId } = await messages.upsertFromProvider(
    last.propertyId,
    {
      ...{ id: `dispute:${last.id}`, provider: "owner", guestName: last.ownerName },
      ...{ kind: "inquiry", state: "open", updatedAt: sentAt },
      messages: [
        {
          ...{ id: `dispute:${last.id}:1`, direction: "inbound", authorType: "guest", sentAt },
          body: `Statement ${last.periodFrom.slice(0, 7)} disputed: ${QUESTION}`,
        },
      ],
    },
    sentAt,
  );
  await messages.setTags(threadId, ["dispute", `statement:${last.id.slice(-6)}`]);
  await repo.setDispute(last.id, "open", threadId);
}

/** Sent and paid in the first days of the month after, not all of them the minute this ran. */
async function onTheirDays(tx: Tx, orgId: string): Promise<void> {
  const on = (days: number, time: string) =>
    sql`least((s.period_to + ${days}::int + ${time}::time) at time zone ${ZONE}, now())`;
  await tx.execute(
    sql`update owner_statement s set generated_at = ${on(1, "08:10")}, created_at = ${on(1, "08:10")},
          approved_at = case when s.approved_at is not null then ${on(2, "09:20")} end,
          sent_at = case when s.sent_at is not null then ${on(2, "09:25")} end,
          paid_at = case when s.paid_at is not null then ${on(4, "10:40")} end
        where s.org_id = ${orgId}`,
  );
  await tx.execute(
    sql`update owner_payout p set created_at = ${on(3, "11:30")}, updated_at = ${on(4, "10:40")},
          paid_at = case when p.paid_at is not null then ${on(4, "10:40")} end
        from owner_statement s where s.id = p.statement_id and s.org_id = ${orgId}`,
  );
}
