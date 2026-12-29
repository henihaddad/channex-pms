import { checklistItems, Id, localToInstant, type LocalDate } from "@pms/core";
import {
  DrizzleCleaningRepository,
  DrizzleOperationsRepository,
  DrizzleOwnerRepository,
  eq,
  schema,
  type Tx,
} from "@pms/db";
import type { WebContainer } from "../container";
import { isOwned } from "./owners";
import type { PlacedProperty } from "./stays";
import type { Team } from "./team";

const HABITS: ReadonlyArray<[string, { minutes?: number; who?: keyof Team }]> = [
  ["belem", { minutes: 240 }],
  ["principe", { minutes: 75 }],
  // one room of the guest house
  ["largo", { minutes: 45 }],
  ["ericeira", { who: "fatima" }],
  ["ribeira", { who: "ines" }],
  ["foz", { who: "ines" }],
];

/** What is done at each clean, in the whole company or at one place; a star asks for a photo. */
const CHECKLISTS: ReadonlyArray<[string, string | null, readonly string[]]> = [
  [
    "changeover",
    null,
    [
      "Change all bed linen and towels",
      "Clean the kitchen and empty the fridge*",
      "Clean the bathroom, check the drains*",
      "Refill coffee, soap and paper",
      "Every key back in its place",
    ],
  ],
  ["mid_stay", null, ["Fresh towels and bed linen", "Clean the bathroom", "Empty the bins"]],
  ["inspection", null, ["Everything in its place*", "Hot water and Wi-Fi", "Welcome basket"]],
  ["changeover", "belem", ["Water the garden", "Garden furniture under the roof"]],
  ["changeover", "ericeira", ["Rinse the surfboards and wetsuits"]],
];

/** Cleans somebody asked for beside those between two guests. */
const EXTRA_CLEANS = [
  ["chiado", 7, "deep", "The oven and the windows on the terrace side"],
  ["cascais", 3, "inspection", "They were here in May and come back: check the sofa bed"],
] as const;

interface Repair {
  place: string;
  words: string;
  severity: "low" | "normal" | "urgent";
  category: "plumbing" | "electrical" | "general";
  /** So many days ago, and by whom. */
  since: number;
  via: "staff" | "cleaner" | "guest";
  who?: keyof Team;
  /** Fixed so many days later: how, by whom and for how much; the owner pays where one does. */
  done?: { after: number; outcome: string; vendor: string; minor: number };
}

/** What broke in the last months. The boiler was looked at before, for the guests who got money back. */
const REPAIRS: readonly Repair[] = [
  {
    ...{ place: "alfama", words: "No hot water: the boiler shows error E9", severity: "urgent" },
    ...{ category: "plumbing", since: 0, via: "staff" },
  },
  {
    ...{ place: "ribeira", words: "Shower drains slowly", severity: "normal" },
    ...{ category: "plumbing", since: 2, via: "cleaner", who: "ines" },
  },
  {
    ...{ place: "chiado", words: "Terrace light flickers", severity: "low" },
    ...{ category: "electrical", since: 6, via: "staff" },
  },
  {
    ...{ place: "alfama", words: "No hot water this evening", severity: "urgent" },
    ...{ category: "plumbing", since: 13, via: "guest", who: "rui" },
    done: {
      ...{ after: 1, outcome: "Pilot light cleaned and lit again" },
      ...{ vendor: "Canalizações Rato", minor: 6_500 },
    },
  },
  {
    ...{ place: "largo", words: "The air conditioning is loud", severity: "normal" },
    ...{ category: "electrical", since: 24, via: "guest", who: "rui" },
    done: { after: 3, outcome: "New fan bearing", vendor: "Frio & Lar", minor: 12_000 },
  },
  {
    ...{ place: "belem", words: "The kitchen tap drips", severity: "normal" },
    ...{ category: "plumbing", since: 41, via: "cleaner", who: "ana" },
    done: {
      ...{ after: 4, outcome: "Kitchen tap replaced" },
      ...{ vendor: "Canalizações Rato", minor: 8_900 },
    },
  },
  {
    ...{ place: "ribeira", words: "Two sockets in the kitchen are dead", severity: "normal" },
    ...{ category: "electrical", since: 52, via: "guest", who: "ines" },
    done: { after: 2, outcome: "Two sockets replaced", vendor: "ElectroPorto", minor: 6_500 },
  },
  {
    ...{ place: "sintra", words: "The chimney smokes into the room", severity: "urgent" },
    ...{ category: "general", since: 66, via: "guest", who: "rui" },
    done: { after: 5, outcome: "Chimney swept", vendor: "Chaminés da Serra", minor: 9_500 },
  },
  {
    ...{ place: "cascais", words: "The balcony door does not lock", severity: "urgent" },
    ...{ category: "general", since: 88, via: "cleaner", who: "ana" },
    done: { after: 1, outcome: "New lock and two keys", vendor: "Chaves do Cais", minor: 11_200 },
  },
];

/** How each place is cleaned, by whom, and what is broken or was. */
export async function seedOperations(
  c: Pick<WebContainer, "crypto">,
  tx: Tx,
  places: readonly PlacedProperty[],
  at: { orgId: string; userId: string; today: LocalDate; nowMs: number; team: Team },
): Promise<void> {
  const { orgId, today, team } = at;
  const find = (key: string) => places.find((p) => p.key === key);
  const cleaning = new DrizzleCleaningRepository(tx, orgId);
  // a clean a week for guests who stay long; the house with the garden takes twice as long; and
  // three places have somebody who always cleans them, so nobody gives those cleans out
  await cleaning.setHabits(null, { minutes: 120, every: 7 });
  for (const [key, { minutes, who }] of HABITS) {
    const p = find(key);
    const own = { ...(minutes ? { minutes } : {}), ...(who ? { who: team[who] } : {}) };
    if (p) await cleaning.setHabits(p.id, own);
  }
  for (const [taskType, key, rows] of CHECKLISTS) {
    const p = key === null ? null : find(key);
    if (p === undefined) continue;
    const items = rows.map((r) => ({
      label: r.replace(/\*$/, ""),
      requiresPhoto: r.endsWith("*"),
    }));
    await cleaning.saveChecklist({
      ...{ taskType, propertyId: p?.id ?? null, items: checklistItems(items) },
    });
  }
  const ops = new DrizzleOperationsRepository(tx, orgId);
  for (const [key, days, type, notes] of EXTRA_CLEANS) {
    const p = find(key);
    if (!p) continue;
    await ops.addClean({
      ...{ propertyId: p.id, unitId: p.roomTypes[0]!.units[0]! },
      ...{ date: today.plusDays(days).toString(), type, from: "11:00", to: "15:00" },
      ...{ notes, assigneeId: null, crewId: null },
    });
  }
  for (const r of REPAIRS) {
    const p = find(r.place);
    if (p) await seedRepair(c, tx, p, r, at);
  }
}

/** One repair; what it cost its owner is an expense of theirs, on the day it was fixed. */
async function seedRepair(
  c: Pick<WebContainer, "crypto">,
  tx: Tx,
  p: PlacedProperty,
  { done, who, ...r }: Repair,
  {
    orgId,
    userId,
    today,
    nowMs,
    team,
  }: { orgId: string; userId: string; today: LocalDate; nowMs: number; team: Team },
): Promise<void> {
  const on = (daysAgo: number, time: string) => {
    const ms = localToInstant(today.minusDays(daysAgo).toString(), time, "Europe/Lisbon");
    return new Date(Math.min(ms, nowMs - 95 * 60_000)).toISOString();
  };
  const id = Id.next();
  const owned = isOwned(p.key);
  await tx.insert(schema.maintenanceIssue).values({
    ...{ id, orgId, propertyId: p.id, unitId: p.roomTypes[0]!.units[0]! },
    ...{ severity: r.severity, category: r.category, description: r.words, reportedVia: r.via },
    ...{ reportedBy: r.via === "staff" ? userId : null, createdAt: on(r.since, "19:40") },
    ...{ state: done ? "closed" : who ? "assigned" : "open", assigneeId: who ? team[who] : null },
    ...(who ? { assignedBy: userId, toldAssigneeId: team[who] } : {}),
    ...(done
      ? {
          ...{ outcome: done.outcome, vendor: done.vendor, costMinor: done.minor },
          ...{ rebillToOwner: owned, closedAt: on(r.since - done.after, "16:20") },
          closedBy: team[who!],
        }
      : {}),
  });
  if (!done || !owned) return;
  const expense = await new DrizzleOwnerRepository(tx, orgId, c.crypto).createExpense({
    ...{ propertyId: p.id, unitId: null, category: "maintenance", vendor: done.vendor },
    ...{ date: today.minusDays(r.since - done.after).toString(), description: done.outcome },
    ...{ amountMinor: done.minor, currency: "EUR", receiptRef: null, rebillable: true },
    ...{ rebillReason: null, submittedBy: team[who!], maintenanceIssueId: id },
  });
  await new DrizzleOwnerRepository(tx, orgId, c.crypto).approveExpense(expense, userId, false);
  // the invoice came the same day, and the host said yes to it
  const day = r.since - done.after;
  await tx
    .update(schema.ownerExpense)
    .set({ createdAt: on(day, "16:45"), approvedAt: on(day, "18:05") })
    .where(eq(schema.ownerExpense.id, expense));
}
