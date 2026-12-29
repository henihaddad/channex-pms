import { asc, eq, sql } from "drizzle-orm";
import { hasAmounts, planFor, type PaymentPlan, type PlannedStay } from "@pms/core";
import * as s from "../schema/index.js";
import { rawRows, type Tx } from "../tenant.js";

/** How guests pay, for each listing and channel (spec 10 §10.4c). */
export class DrizzlePaymentPlanRepository {
  constructor(
    private readonly tx: Tx,
    private readonly orgId: string,
  ) {}

  /** Every plan, in the order they stand in. */
  async list(): Promise<PaymentPlan[]> {
    const rows = await this.tx
      .select()
      .from(s.paymentPlan)
      .orderBy(asc(s.paymentPlan.position), asc(s.paymentPlan.createdAt), asc(s.paymentPlan.id));
    return rows.map((r) => ({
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
    }));
  }

  /** The plan of a booking of this listing on this channel; null when none covers it. */
  async for(stay: PlannedStay): Promise<PaymentPlan | null> {
    return planFor(await this.list(), stay);
  }

  /** The plan of whoever books this listing with the host today, on the website or on the phone. */
  async direct(propertyId: string): Promise<PaymentPlan | null> {
    const [place] = await this.tx
      .select({ currency: s.property.currency })
      .from(s.property)
      .where(eq(s.property.id, propertyId));
    return place ? this.for({ propertyId, channel: "direct", currency: place.currency }) : null;
  }

  async save(p: PaymentPlan): Promise<void> {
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
}
