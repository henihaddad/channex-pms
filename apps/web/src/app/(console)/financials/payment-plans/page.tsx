import { getLocale, getTranslations } from "next-intl/server";
import { READY_PLANS, hasAmounts } from "@pms/core";
import type { PaymentPlansView } from "@pms/jobs";
import Link from "@/components/link";
import { amounts } from "@/components/finance";
import {
  Alert,
  Card,
  ConfirmSubmit,
  LinkButton,
  PageHeader,
  Stat,
  SwitchSubmit,
} from "@/components/ui";
import { channelName } from "@/lib/channels";
import { listWords } from "@/lib/nights";
import { capital, dotted } from "@/lib/format";
import { planWords, type SayPlan } from "@/lib/payment-words";
import { guard } from "@/server/guard";
import { HowToPayForm } from "./how-to-pay";
import { deletePlanAction, setRemindersAction, switchPlanAction } from "./plans.actions";
import { processorName } from "@/server/processor-name";
import { loadPlans } from "./view";

export async function generateMetadata() {
  const t = await getTranslations("paymentPlans");
  return { title: t("title") };
}

const HOME = "/financials/payment-plans";
const READY = Object.keys(READY_PLANS) as Array<keyof typeof READY_PLANS>;

/**
 * Payment plans (spec 10 §10.4c; owner-operators and finance): who pays what and when, what the
 * plans collected and what is late, and what happens without anybody pressing a button.
 */
export default async function PaymentPlansPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const [query, t, locale, v] = await Promise.all([
    searchParams,
    getTranslations("paymentPlans"),
    getLocale(),
    guard(() => loadPlans()),
  ]);
  const s = v.stats;
  const ready = <Ready />;
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t("title")}
        description={t("lead")}
        actions={
          <LinkButton href={`${HOME}/new`} variant="primary" data-testid="new-plan">
            {t("new")}
          </LinkButton>
        }
      />
      {query.done === "saved" || query.done === "deleted" ? (
        <Alert tone="success" data-testid="plan-notice">
          {t(query.done)}
        </Alert>
      ) : null}
      {v.processor.kind === "unconfigured" ? (
        <Alert tone="info" live={false} title={t("noProcessor.title")}>
          {t("noProcessor.body")}{" "}
          <Link href="/settings/integrations" className="font-semibold underline">
            {t("noProcessor.link")}
          </Link>
        </Alert>
      ) : null}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="payment-stats">
        <Stat
          label={t("stat.online")}
          value={amounts(s.online, v.currency, locale)}
          hint={t("stat.onlineHint", { n: s.onlineCount })}
        />
        <Stat
          label={t("stat.late")}
          value={
            <span className={s.lateCount > 0 ? "text-warning" : undefined}>
              {amounts(s.late, v.currency, locale)}
            </span>
          }
          hint={t("stat.lateHint", { n: s.lateCount })}
          {...(s.lateCount > 0 ? { href: "/financials#guests-owe" } : {})}
        />
        <Stat
          label={t("stat.held")}
          value={amounts(s.held, v.currency, locale)}
          hint={t("stat.heldHint", { n: s.heldCount })}
        />
        <Stat
          label={t("stat.back")}
          value={amounts(s.refunds, v.currency, locale)}
          hint={t("stat.backHint", { n: s.refundsCount })}
        />
      </div>
      <Plans view={v} locale={locale} />
      {v.plans.length === 0 ? ready : null}
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <Itself view={v} />
        <Card title={t("settings.howToPay")} description={t("settings.howToPayHint")}>
          <HowToPayForm
            text={v.howToPay ?? ""}
            labels={{
              field: t("settings.howToPay"),
              placeholder: t("settings.howToPayPlaceholder"),
              save: t("settings.save"),
              saving: t("editor.saving"),
              saved: t("settings.saved"),
            }}
          />
        </Card>
      </div>
      {v.plans.length === 0 ? null : ready}
    </div>
  );
}

async function Plans({ view: v, locale }: { view: PaymentPlansView; locale: string }) {
  const t = await getTranslations("paymentPlans");
  const say = t as unknown as SayPlan;
  if (v.plans.length === 0)
    return (
      <Card title={t("list.emptyTitle")}>
        <p className="max-w-prose text-sm text-muted">{t("list.emptyBody")}</p>
      </Card>
    );
  const channel = (c: string) =>
    c === "direct" ? t("editor.direct") : c === "other" ? t("editor.otherChannel") : channelName(c);
  const several = new Set(v.properties.map((p) => p.currency)).size > 1;
  return (
    <Card title={t("list.title")} {...(v.plans.length > 1 ? { description: t("list.hint") } : {})}>
      <ul className="flex flex-col divide-y divide-border">
        {v.plans.map((p) => {
          const words = capital(planWords(p, say, p.currency ?? v.currency, locale), locale);
          const unused = p.enabled && p.used === 0 && v.properties.length > 0;
          return (
            <li
              key={p.id}
              data-testid="plan-row"
              data-enabled={p.enabled ? "1" : "0"}
              className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-3 py-4 first:pt-0 last:pb-0 sm:grid-cols-[auto_minmax(0,1fr)_auto]"
            >
              <form action={switchPlanAction} className="flex self-start sm:self-center">
                <input type="hidden" name="id" value={p.id} />
                <SwitchSubmit
                  on={p.enabled}
                  name="on"
                  label={t("list.switch", { name: p.name })}
                  testId="plan-switch"
                />
              </form>
              <div className="min-w-0">
                <Link href={`${HOME}/${p.id}`} className="text-sm font-semibold hover:underline">
                  {p.name}
                </Link>
                {words === p.name ? null : <p className="mt-0.5 text-[13px]">{words}</p>}
                <p className="mt-0.5 text-[13px] text-muted">
                  {dotted(
                    locale,
                    p.propertyIds.length > 0
                      ? t("list.some", { n: p.propertyIds.length })
                      : t("list.all"),
                    p.channels.length > 0
                      ? listWords(p.channels.map(channel), locale)
                      : t("list.anyChannel"),
                    p.keepCard && v.processor.keeps && p.parts.length > 0 && t("list.card"),
                    !p.enabled && t("list.off"),
                  )}
                </p>
                {unused ? (
                  <p className="mt-1 text-[13px] text-warning" data-testid="plan-unused">
                    {t("list.unused")}
                  </p>
                ) : several && p.currency && hasAmounts(p) ? (
                  <p className="mt-1 text-[13px] text-muted">
                    {t("list.currency", { currency: p.currency })}
                  </p>
                ) : null}
              </div>
              <div className="col-start-2 flex items-center gap-2 sm:col-start-auto">
                <LinkButton href={`${HOME}/${p.id}`} size="sm">
                  {t("list.edit")}
                </LinkButton>
                <form action={deletePlanAction}>
                  <input type="hidden" name="id" value={p.id} />
                  <ConfirmSubmit
                    title={t("list.deleteTitle", { name: p.name })}
                    body={t("list.deleteBody")}
                    confirmLabel={t("list.deleteConfirm")}
                    cancelLabel={t("list.keep")}
                    variant="danger"
                    testId="delete-plan"
                  >
                    {t("list.delete")}
                  </ConfirmSubmit>
                </form>
              </div>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

async function Ready() {
  const t = await getTranslations("paymentPlans.ready");
  return (
    <section className="flex flex-col gap-3" aria-labelledby="ready-plans">
      <h2 id="ready-plans" className="font-display text-lg font-bold">
        {t("title")}
      </h2>
      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {READY.map((key) => (
          <li key={key} className="flex">
            <Link
              href={`${HOME}/new?ready=${key}`}
              data-testid={`ready-${key}`}
              className="flex w-full flex-col gap-2 rounded-card border border-border bg-surface p-4 transition-colors hover:border-accent"
            >
              <PlanGlyph plan={key} />
              <span className="mt-1 text-sm font-semibold">{t(`${key}.name`)}</span>
              <span className="text-[13px] leading-snug text-muted">{t(`${key}.body`)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** When the money comes: from booking on the start side to arrival on the end side. */
function PlanGlyph({ plan }: { plan: keyof typeof READY_PLANS }) {
  const at: Record<keyof typeof READY_PLANS, Array<[number, number]>> = {
    all_now: [[0, 100]],
    part_now: [
      [0, 30],
      [68, 70],
    ],
    before_arrival: [[80, 100]],
    on_arrival: [[100, 100]],
  };
  return (
    <span aria-hidden="true" className="relative me-2 block h-9 border-b border-border-control">
      {at[plan].map(([where, share]) => (
        <span
          key={where}
          className="absolute bottom-0 w-2.5 rounded-t-[3px] bg-accent"
          style={{
            insetInlineStart: `calc(${String(where)}% - ${where === 0 ? "0px" : "10px"})`,
            height: `${String(Math.max(30, share))}%`,
          }}
        />
      ))}
    </span>
  );
}

/** What nobody has to press a button for. */
async function Itself({ view: v }: { view: PaymentPlansView }) {
  const t = await getTranslations("paymentPlans");
  const name = await processorName(v.processor.kind);
  const facts: Array<[string, string]> = [
    [t("itself.refused"), t("itself.refusedBody")],
    [t("itself.changed"), t("itself.changedBody")],
    [t("itself.cancelled"), t("itself.cancelledBody")],
  ];
  return (
    <Card title={t("itself.title")}>
      <form action={setRemindersAction} className="flex items-start gap-3.5">
        <SwitchSubmit
          on={v.reminders}
          name="on"
          label={t("settings.reminders")}
          testId="reminders-switch"
        />
        <div className="min-w-0 pt-0.5">
          <p className="text-sm font-semibold">{t("settings.reminders")}</p>
          <p className="mt-0.5 text-[13px] text-muted">{t("settings.remindersHint")}</p>
        </div>
      </form>
      <dl className="mt-4 flex flex-col divide-y divide-border border-t border-border">
        {(v.processor.kind === "unconfigured" ? facts.slice(1) : facts).map(([label, body]) => (
          <div key={label} className="py-3">
            <dt className="text-sm font-semibold">{label}</dt>
            <dd className="m-0 mt-0.5 text-[13px] text-muted">{body}</dd>
          </div>
        ))}
        {v.processor.kind === "unconfigured" ? null : (
          <div className="pt-3">
            <dt className="text-sm font-semibold">{t("itself.cards")}</dt>
            <dd className="m-0 mt-0.5 text-[13px] text-muted">
              {t(v.processor.keeps ? "itself.keeps" : "itself.keepsNot", { name })}{" "}
              {t(v.processor.holds ? "itself.holds" : "itself.holdsNot")}{" "}
              <Link href="/settings/integrations" className="font-semibold text-accent underline">
                {t("itself.manage")}
              </Link>
            </dd>
          </div>
        )}
      </dl>
    </Card>
  );
}
