import { asc, eq, sql } from "drizzle-orm";
import {
  channelKey,
  hasAmounts,
  planFor,
  plansFromRules,
  type PaymentAmount,
  type PaymentPlan,
  type PaymentTrigger,
} from "@pms/core";
import * as s from "../schema/index.js";
import { rawRows, type Tx } from "../tenant.js";

/** How guests pay, per listing and channel (spec 10 §10.4c). */
export class DrizzlePaymentPlanRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
  ) {}

  /** Every plan in the order they stand in, with the rules from before there were plans among them. */
  async list(): Promise<PaymentPlan[]> {
    const rows = await this.tx
      .select()
      .from(s.paymentPlan)
      .orderBy(asc(s.paymentPlan.position), asc(s.paymentPlan.createdAt));
    return [
      ...rows.map((r) => ({
        id: r.id,
        name: r.name,
        parts: r.parts,
        keepCard: r.keepCard,
        deposit: r.deposit,
        currency: r.currency,
        propertyIds: r.propertyIds,
        channels: r.channels,
        enabled: r.enabled,
        position: r.position,
      })),
      ...(await this.fromRules()),
    ];
  }

  /** The plan of a booking of this listing on this channel; null when none covers it. */
  async for(stay: {
    propertyId: string;
    channel: string | null;
    currency: string;
  }): Promise<PaymentPlan | null> {
    return planFor(await this.list(), { ...stay, channel: channelKey(stay.channel) });
  }

  async save(p: PaymentPlan): Promise<void> {
    await this.adoptRules();
    const row = {
      name: p.name,
      parts: p.parts,
      keepCard: p.keepCard,
      deposit: p.deposit,
      currency: hasAmounts(p) ? p.currency : null,
      propertyIds: p.propertyIds,
      channels: p.channels,
      enabled: p.enabled,
      position: p.position,
    };
    await this.tx
      .insert(s.paymentPlan)
      .values({ id: p.id, orgId: this.orgId, ...row })
      .onConflictDoUpdate({
        target: s.paymentPlan.id,
        set: { ...row, updatedAt: sql`now()` },
      });
  }

  async remove(id: string): Promise<void> {
    await this.adoptRules();
    await this.tx.delete(s.paymentPlan).where(eq(s.paymentPlan.id, id));
  }

  private async setting(key: string): Promise<string | null> {
    const [r] = await rawRows<{ v: string | null }>(
      this.tx,
      sql`select settings->>${key} as v from organization where id = ${this.orgId}`,
    );
    return r?.v ?? null;
  }

  private async set(key: string, value: string): Promise<void> {
    await this.tx.execute(
      sql`update organization set settings = settings || jsonb_build_object(${key}::text, ${value}::text), updated_at = now() where id = ${this.orgId}`,
    );
  }

  /** Whether guests are written to by themselves when something falls due. On unless switched off. */
  async reminders(): Promise<boolean> {
    return (await this.setting("payment_reminders")) !== "off";
  }
  setReminders(on: boolean): Promise<void> {
    return this.set("payment_reminders", on ? "on" : "off");
  }

  /** Other ways to pay, in the host's own words: bank details, cash on arrival. Guests read it. */
  async howToPay(): Promise<string | null> {
    return (await this.setting("how_to_pay"))?.trim() || null;
  }
  setHowToPay(text: string): Promise<void> {
    return this.set("how_to_pay", text.trim());
  }

  private async fromRules(): Promise<PaymentPlan[]> {
    const rows = await this.tx
      .select()
      .from(s.paymentRule)
      .orderBy(asc(s.paymentRule.position), asc(s.paymentRule.id));
    return plansFromRules(
      rows.map((r) => ({
        id: r.id,
        name: r.name,
        trigger: r.trigger as PaymentTrigger,
        offsetDays: r.offsetDays,
        amount: ((): PaymentAmount => {
          if (r.amountKind === "percent") return { kind: "percent", percentBps: r.amountValue };
          if (r.amountKind === "fixed") return { kind: "fixed", amountMinor: r.amountValue };
          return { kind: "remainder" };
        })(),
        propertyIds: r.propertyIds,
        channels: r.channels,
        enabled: r.enabled,
        position: r.position,
      })),
      channelKey,
    );
  }

  /** The first change made to the plans turns the old rules into plans for good. */
  private async adoptRules(): Promise<void> {
    const plans = await this.fromRules();
    if (plans.length === 0) return;
    await this.tx
      .insert(s.paymentPlan)
      .values(plans.map((p) => ({ ...p, orgId: this.orgId })))
      .onConflictDoNothing();
    await this.tx.delete(s.paymentRule).where(eq(s.paymentRule.orgId, this.orgId));
  }
}
