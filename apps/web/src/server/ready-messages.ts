import type { AutomationRule, AutomationTrigger, MessageTemplate } from "@pms/core";
import { AUTOPILOT_LANGUAGES, type AutopilotLanguage } from "@pms/core";
import { DrizzleMessagingRepository } from "@pms/db";
import { container } from "./container";
import type { ActorCtx } from "./with-permission";

/**
 * Messages a host switches on instead of writing them (spec 09 §9.5): the first time, the
 * switch makes one template per language under one name and the rule that sends them. From then
 * on they are templates and rules like any other, to be changed or renamed in the inbox.
 */
export interface ReadyMessage {
  days: number;
  at: string;
  on: boolean;
}

export interface ReadyPlan {
  trigger: AutomationTrigger;
  /** Days before the day the trigger is about, or after it. */
  offsetDays?: number;
  atLocalTime?: string;
  conditions?: AutomationRule["conditions"];
}
/** A moment that is counted from a day, which is every one but "as soon as". */
export type TimedPlan = ReadyPlan & Required<Pick<ReadyPlan, "offsetDays" | "atLocalTime">>;

export async function messagesWith(ctx: ActorCtx, variable: string) {
  const repo = new DrizzleMessagingRepository(ctx.tx, ctx.orgId, (await container()).crypto);
  const templates = (await repo.listTemplates()).filter((t) => t.body.includes(variable));
  const rules = (await repo.listRules()).filter((r) =>
    templates.some((t) => t.id === r.templateId),
  );
  return { repo, templates, rules };
}

/** The rule that does this job already: one that is switched on before one that is not. */
export const already = <R extends AutomationRule>(
  rules: readonly R[],
  fits: (r: R) => boolean,
): R | undefined => rules.find((r) => fits(r) && r.enabled) ?? rules.find(fits);

export const asReady = (r: AutomationRule | undefined, plan: TimedPlan): ReadyMessage | null =>
  r
    ? {
        days: Math.abs(r.offsetDays ?? plan.offsetDays),
        at: r.atLocalTime ?? plan.atLocalTime,
        on: r.enabled,
      }
    : null;

/** The host may have a text of that name about something else: theirs is left alone. */
function freeName(name: string, templates: readonly MessageTemplate[]): string {
  const taken = new Set(templates.map((t) => t.name));
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? name : `${name} (${String(n)})`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** One template per language, and a rule that is switched on. */
export async function makeReady(
  ctx: ActorCtx,
  repo: DrizzleMessagingRepository,
  m: {
    template: string;
    category: string;
    rule: string;
    plan: ReadyPlan;
    body: (language: AutopilotLanguage) => string;
    /** Templates of that name that are there already: another rule sends them too. */
    has?: readonly MessageTemplate[];
  },
): Promise<void> {
  const ids = new Map<string, string>(
    (m.has ?? []).filter((t) => t.name === m.template).map((t) => [t.locale, t.id]),
  );
  const template = ids.size ? m.template : freeName(m.template, await repo.listTemplates());
  for (const locale of AUTOPILOT_LANGUAGES)
    if (!ids.has(locale))
      ids.set(
        locale,
        await repo.saveTemplate({
          name: template,
          category: m.category,
          locale,
          channelScope: null,
          body: m.body(locale),
          warnings: [],
          createdBy: ctx.userId,
        }),
      );
  // a rule is saved switched off: this switch is what turns it on
  const id = await repo.saveRule({
    name: m.rule,
    trigger: m.plan.trigger,
    offsetDays: m.plan.offsetDays ?? null,
    atLocalTime: m.plan.atLocalTime ?? null,
    conditions: m.plan.conditions ?? {},
    templateId: ids.get(ctx.locale) ?? ids.get("en")!,
    quietFrom: null,
    quietTo: null,
    createdBy: ctx.userId,
  });
  await repo.setRuleEnabled(id, true);
}
