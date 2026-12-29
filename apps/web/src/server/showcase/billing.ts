import { draftInvoice, Id, LocalDate } from "@pms/core";
import { DrizzlePlatformRepository, schema, type Tx } from "@pms/db";
import type { WebContainer } from "../container";
import { LISTINGS } from "./data";

/** The plan the company is on, and how many of its months are kept here (spec 12 §12.5). */
const SUBSCRIBED = { plan: "growth", months: 6, users: 8 };
/** Its rooms: a home counts as one. */
const UNITS = LISTINGS.flatMap((l) => l.roomTypes ?? [{ countOfRooms: 1 }]).reduce(
  (n, r) => n + r.countOfRooms,
  0,
);

/** What the company pays for this product: a plan, a card, what it uses and an invoice each month. */
export async function seedSubscription(
  c: Pick<WebContainer, "crypto">,
  tx: Tx,
  { orgId, today, email }: { orgId: string; today: LocalDate; email: string },
): Promise<void> {
  const repo = new DrizzlePlatformRepository(tx, orgId, c.crypto);
  const plan = (await repo.plans()).find((p) => p.key === SUBSCRIBED.plan);
  if (!plan) return;
  const first = LocalDate.of(today.year, today.month, 1);
  const month = (n: number) => first.plusMonths(n).toString();
  // the number that stands for nobody in particular in Portugal
  const customer = { country: "PT", vatId: "PT999999990" };
  await repo.saveSubscription({
    ...{ planId: plan.id, annual: false, addOns: [], trialEndsOn: null, ...customer },
    ...{ periodFrom: month(0), periodTo: month(1) },
    ...{ billingEmail: email, billingName: "Saudade Stays, Lda." },
  });
  await repo.updateSubscription({
    customerRef: `cus_fake_${orgId.slice(-12)}`,
    paymentMethod: { methodRef: "pm_sample", brand: "visa", last4: "4242" },
  });

  const since = first.plusMonths(-SUBSCRIBED.months);
  const used = { activeUnits: UNITS, properties: LISTINGS.length, users: SUBSCRIBED.users };
  const days = Array.from({ length: since.daysUntil(today) + 1 }, (_, i) => ({
    ...{ id: Id.next(), orgId, date: since.plusDays(i).toString(), ...used, rooms: UNITS },
  }));
  await tx.insert(schema.usageRecord).values(days);
  await tx.insert(schema.billingInvoice).values(
    Array.from({ length: SUBSCRIBED.months }, (_, i) => {
      const period = { from: month(i - SUBSCRIBED.months), to: month(i + 1 - SUBSCRIBED.months) };
      const draft = draftInvoice({
        ...{ plan, records: days, period, customer },
        ...{ addOns: [], annual: false, sellerCountry: "PT" },
      });
      return {
        ...{ id: Id.next(), orgId, periodFrom: period.from, periodTo: period.to, state: "paid" },
        ...{ currency: draft.currency, draft: draft as unknown as Record<string, unknown> },
        ...{ subtotalMinor: draft.subtotalMinor, vatMinor: draft.vat.amountMinor },
        ...{ totalMinor: draft.totalMinor, providerRef: `in_fake_${period.from}` },
        ...{ issuedAt: `${period.to}T04:10:00Z`, paidAt: `${period.to}T04:11:00Z` },
      };
    }),
  );
}
