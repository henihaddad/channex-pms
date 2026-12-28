"use server";

import { revalidatePath } from "next/cache";
import {
  DrizzlePlatformRepository,
  portfolioZone,
  type ExportRow,
  type InvoiceRow,
  type SubscriptionRow,
} from "@pms/db";
import {
  attachPaymentMethod,
  choosePlan,
  saveHostedCard,
  transitionTenant,
  type TxRunner,
} from "@pms/jobs";
import { purgedOn, type Plan, type TenantState } from "@pms/core";
import { goTo, withPermission } from "@/server/with-permission";
import { container } from "@/server/container";

export interface BillingView {
  hosted: boolean;
  name: string;
  state: TenantState;
  /** The day everything is deleted, once somebody closed the account (spec 12 §12.3). */
  purgedOn: string | null;
  /** The sample portfolio is thrown away from its own banner, not closed here. */
  sample: boolean;
  createdAt: string;
  plans: Plan[];
  subscription: SubscriptionRow | null;
  usage: { activeUnits: number; properties: number; users: number };
  peak: number;
  invoices: InvoiceRow[];
  exports: ExportRow[];
  /** Where the times on the page are. */
  timezone: string;
  quota: { warnings: string[]; exceeded: string | null };
}

const str = (fd: FormData, k: string): string => String(fd.get(k) ?? "").trim();

export const loadBilling = withPermission<[], BillingView>(
  "billing:read",
  { scope: "organization", audit: false },
  async (ctx) => {
    const c = await container();
    const repo = new DrizzlePlatformRepository(ctx.tx, ctx.orgId, c.crypto);
    const org = await repo.orgState();
    const subscription = await repo.subscription();
    const usage = await repo.usageSnapshot();
    const records = subscription
      ? await repo.usage(subscription.periodFrom, subscription.periodTo)
      : [];
    const peak = Math.max(usage.activeUnits, ...records.map((r) => r.activeUnits));
    const { quotaCheck } = await import("@pms/core");
    const q = subscription
      ? quotaCheck(
          subscription.plan.quotas,
          { ...usage, apiRequestsLastMinute: 0, storageMb: 0 },
          "report",
        )
      : { allow: true as const, warnings: [] };
    return {
      hosted: c.hosted,
      name: org.name,
      state: org.state,
      purgedOn: org.closing ? purgedOn(org.closing) : null,
      sample: org.sample,
      createdAt: org.createdAt,
      plans: await repo.plans(),
      subscription,
      usage: { activeUnits: usage.activeUnits, properties: usage.properties, users: usage.users },
      peak,
      invoices: await repo.invoices(),
      exports: await repo.exports(c.clock.now().toString()),
      timezone: await portfolioZone(ctx.tx),
      quota: { warnings: q.warnings, exceeded: q.allow ? null : q.reason },
    };
  },
);

/** Self-service plan choice (§12.5). The provider call sits between two transactions of the same action. */
export const choosePlanAction = withPermission<[FormData], void>(
  "billing:manage",
  {
    scope: "organization",
    subject: () => ({ kind: "subscription", id: "current" }),
    auditInput: (fd) => ({ plan: fd.get("planKey") }),
  },
  async (ctx, fd) => {
    const c = await container();
    await choosePlan(
      {
        db: c.db.db,
        clock: c.clock,
        crypto: c.crypto,
        log: c.log,
        mailer: c.mailer,
        billing: c.billing,
        appUrl: c.config.NEXT_PUBLIC_APP_URL,
      },
      ctx.orgId,
      {
        planKey: str(fd, "planKey"),
        annual: fd.get("annual") === "on",
        addOns: fd.getAll("addOn").map(String),
        billingEmail: str(fd, "billingEmail"),
        billingName: str(fd, "billingName"),
        vatId: str(fd, "vatId") || null,
        userId: ctx.userId,
      },
      (fn) => fn(ctx.tx),
    );
    revalidatePath("/settings/billing");
  },
);

export const attachCardAction = withPermission<[FormData], void>(
  "billing:manage",
  {
    scope: "organization",
    subject: () => ({ kind: "subscription", id: "current" }),
    redact: ["cardToken"],
  },
  async (ctx, fd) => {
    const c = await container();
    const deps = {
      db: c.db.db,
      clock: c.clock,
      crypto: c.crypto,
      log: c.log,
      mailer: c.mailer,
      billing: c.billing,
    };
    const run: TxRunner = (fn) => fn(ctx.tx);
    // back from the processor's own page (Whop, ADR-0014): leave the return URL either way
    if (str(fd, "cardToken") === "hosted") {
      const saved = await saveHostedCard(deps, ctx.orgId, run);
      revalidatePath("/settings/billing");
      return goTo(saved ? "/settings/billing" : "/settings/billing?card=failed");
    }
    await attachPaymentMethod(deps, ctx.orgId, str(fd, "cardToken"), run);
    revalidatePath("/settings/billing");
  },
);

export const cancelSubscriptionAction = withPermission<[FormData], void>(
  "billing:manage",
  { scope: "organization", subject: () => ({ kind: "subscription", id: "current" }) },
  async (ctx) => {
    const c = await container();
    await new DrizzlePlatformRepository(ctx.tx, ctx.orgId, c.crypto).updateSubscription({
      cancelAtPeriodEnd: true,
    });
    revalidatePath("/settings/billing");
  },
);

/** Offboarding (§12.3): everything exportable, unaided. */
export const requestExportAction = withPermission<[FormData], void>(
  "export:execute",
  { scope: "organization", subject: () => ({ kind: "data_export", id: "new" }) },
  async (ctx) => {
    const c = await container();
    await new DrizzlePlatformRepository(ctx.tx, ctx.orgId, c.crypto).requestExport(ctx.userId);
    revalidatePath("/settings/billing");
  },
);

const wholeAccount = {
  scope: "organization",
  subject: () => ({ kind: "organization", id: "current" }),
} as const;

/** Leaving (§12.3): the console closes, sync stops, everything is deleted after `CLOSING_DAYS`. */
export const leavePlatformAction = withPermission<[FormData], void>(
  "org:delete",
  wholeAccount,
  async (ctx) => {
    const by = { type: "user", id: ctx.userId } as const;
    await transitionTenant(await container(), ctx.tx, ctx.orgId, "offboarding_requested", by);
    revalidatePath("/", "layout");
  },
);

/** Changing one's mind gives everything back and needs no password: nothing is lost by it. */
export const keepAccountAction = withPermission<[FormData], void>(
  "org:delete",
  { ...wholeAccount, stepUp: false },
  async (ctx) => {
    const by = { type: "user", id: ctx.userId } as const;
    await transitionTenant(await container(), ctx.tx, ctx.orgId, "stayed", by);
    revalidatePath("/", "layout");
    return goTo("/settings/billing?kept=1");
  },
);
