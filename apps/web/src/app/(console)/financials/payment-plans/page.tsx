import { getLocale, getTranslations } from "next-intl/server";
import { hasAmounts, READY_PLANS } from "@pms/core";
import Link from "@/components/link";
import { CopyField } from "@/components/copy-field";
import { Dotted } from "@/components/dotted";
import { amounts } from "@/components/finance";
import { Alert, Card, ConfirmSubmit, LinkButton, PageHeader, Stat } from "@/components/ui";
import { channelLabel, listed } from "@/lib/format";
import { planWords, type SayPlan } from "@/lib/payment-words";
import { guard } from "@/server/guard";
import { processorName } from "@/server/processor-name";
import { HowToPayForm } from "./how-to-pay";
import { deletePlanAction } from "./plans.actions";
import { PlanSwitch, RemindersSwitch } from "./switches";
import { loadPlans, type PlansPage } from "./view";

export async function generateMetadata() {
  const t = await getTranslations("paymentPlans");
  return { title: t("title") };
}

const HOME = "/financials/payment-plans";
type Ready = keyof typeof READY_PLANS;
const READY = Object.keys(READY_PLANS) as Ready[];

/**
 * Payment plans (spec 10 §10.4c; owner-operators and finance): who pays what and when, what the
 * plans collected and what is late, and what happens without anybody pressing a button.
 */
export default async function PaymentPlansPage({
  searchParams,
}: {
  searchParams: Promise<{ done?: string }>;
}) {
  const [query, t, locale, v] = await Promise.all([
    searchParams,
    getTranslations("paymentPlans"),
    getLocale(),
    guard(() => loadPlans()),
  ]);
  const s = v.stats;
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t("title")}
        description={t("lead")}
        actions={
          v.mayEdit ? (
            <LinkButton href={`${HOME}/new`} variant="primary" data-testid="new-plan">
              {t("new")}
            </LinkButton>
          ) : null
        }
      />
      {query.done === "saved" || query.done === "deleted" ? (
        <Alert tone="success" data-testid="plan-notice">
          {t(query.done)}
        </Alert>
      ) : null}
      {v.mayEdit ? null : <p className="text-sm text-muted">{t("readOnly")}</p>}
      {v.processor.kind === "unconfigured" ? (
        <Alert
          tone={v.howToPay ? "info" : "warning"}
          live={false}
          title={t("noProcessor.title")}
          data-testid="no-processor"
        >
          {t(v.howToPay ? "noProcessor.body" : "noProcessor.missing")}{" "}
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
          {...(s.lateCount > 0 ? { href: "/financials#waiting" } : {})}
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
      {v.plans.length === 0 && v.mayEdit ? <ReadyMade /> : null}
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <Itself view={v} />
        <Card title={t("settings.howToPay")} description={t("settings.howToPayHint")}>
          {v.mayEdit ? (
            <HowToPayForm text={v.howToPay ?? ""} />
          ) : (
            <p className="text-sm whitespace-pre-line" dir="auto">
              {v.howToPay ?? "–"}
            </p>
          )}
        </Card>
      </div>
      {v.plans.length > 0 && v.mayEdit ? <ReadyMade /> : null}
    </div>
  );
}

async function Plans({ view: v, locale }: { view: PlansPage; locale: string }) {
  const t = await getTranslations("paymentPlans");
  const say = t as unknown as SayPlan;
  if (v.plans.length === 0)
    return (
      <Card title={t("list.emptyTitle")}>
        <p className="max-w-prose text-sm text-muted">{t("list.emptyBody")}</p>
      </Card>
    );
  const channel = (c: string) =>
    c === "other" ? t("editor.otherChannel") : channelLabel(c, t("editor.direct"));
  const several = new Set(v.properties.map((p) => p.currency)).size > 1;
  return (
    <Card title={t("list.title")} description={v.plans.length > 1 ? t("list.hint") : undefined}>
      <ul className="flex flex-col divide-y divide-border">
        {v.plans.map((p) => {
          const words = planWords(p, say, p.currency ?? v.currency, locale);
          const unused = p.enabled && p.used === 0 && v.properties.length > 0;
          return (
            <li
              key={p.id}
              data-testid="plan-row"
              data-enabled={p.enabled ? "1" : "0"}
              className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-3 py-4 first:pt-0 last:pb-0 sm:grid-cols-[auto_minmax(0,1fr)_auto]"
            >
              <div className="self-start sm:self-center">
                {v.mayEdit ? <PlanSwitch id={p.id} name={p.name} on={p.enabled} /> : null}
              </div>
              <div className="min-w-0">
                {v.mayEdit ? (
                  <Link href={`${HOME}/${p.id}`} className="text-sm font-semibold hover:underline">
                    <bdi>{p.name}</bdi>
                  </Link>
                ) : (
                  <strong className="text-sm font-semibold">
                    <bdi>{p.name}</bdi>
                  </strong>
                )}
                {words.toLocaleLowerCase(locale) === p.name.toLocaleLowerCase(locale) ? null : (
                  <p className="mt-0.5 text-[13px] first-letter:uppercase">{words}</p>
                )}
                <p className="mt-0.5 text-[13px] text-muted">
                  <Dotted
                    parts={[
                      p.propertyIds.length > 0
                        ? t("list.some", { n: p.propertyIds.length })
                        : t("list.all"),
                      p.channels.length > 0
                        ? listed(p.channels.map(channel), locale)
                        : t("list.anyChannel"),
                      p.keepCard && v.processor.keeps && p.parts.length > 0 && t("list.card"),
                      !p.enabled && t("list.off"),
                    ]}
                  />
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
              {v.mayEdit ? (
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
                      testId="delete-plan"
                    >
                      {t("list.delete")}
                    </ConfirmSubmit>
                  </form>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

async function ReadyMade() {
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

/** How far between booking and arrival each payment stands, and what share it takes, in percent. */
const GLYPHS: Record<Ready, Array<{ at: number; share: number }>> = {
  all_now: [{ at: 0, share: 100 }],
  part_now: [
    { at: 0, share: 30 },
    { at: 68, share: 70 },
  ],
  before_arrival: [{ at: 80, share: 100 }],
  on_arrival: [{ at: 100, share: 100 }],
};

/** When the money comes: from booking on the start side to arrival on the end side. */
function PlanGlyph({ plan }: { plan: Ready }) {
  return (
    <span aria-hidden="true" className="relative me-2 block h-9 border-b border-border-control">
      {GLYPHS[plan].map(({ at, share }) => (
        <span
          key={at}
          className="absolute bottom-0 w-2.5 rounded-t-[3px] bg-accent"
          style={{
            insetInlineStart: at === 0 ? "0" : `calc(${String(at)}% - 10px)`,
            height: `${String(Math.max(30, share))}%`,
          }}
        />
      ))}
    </span>
  );
}

/** What nobody has to press a button for. */
async function Itself({ view: v }: { view: PlansPage }) {
  const t = await getTranslations("paymentPlans");
  const online = v.processor.kind !== "unconfigured";
  const deposit = online ? (v.processor.holds ? "depositHolds" : "depositCharges") : "depositHand";
  const facts: Array<[string, string]> = [
    ...(online
      ? [
          [t("itself.refused"), t(v.reminders ? "itself.refusedBody" : "itself.refusedQuiet")] as [
            string,
            string,
          ],
        ]
      : []),
    [t("itself.changed"), t("itself.changedBody")],
    [t("itself.cancelled"), t(online ? "itself.cancelledBody" : "itself.cancelledBodyHand")],
    ...(v.plans.some((p) => p.deposit)
      ? [[t("itself.deposit"), t(`itself.${deposit}`)] as [string, string]]
      : []),
  ];
  return (
    <Card title={t("itself.title")}>
      {v.mayEdit ? (
        <RemindersSwitch on={v.reminders} hint={t("settings.remindersHint")}>
          {t("settings.reminders")}
        </RemindersSwitch>
      ) : null}
      <dl className="mt-4 flex flex-col divide-y divide-border border-t border-border">
        {facts.map(([label, body]) => (
          <div key={label} className="py-3">
            <dt className="text-sm font-semibold">{label}</dt>
            <dd className="m-0 mt-0.5 text-[13px] text-muted">{body}</dd>
          </div>
        ))}
        {online && v.connected.includes("booking_com") ? (
          <div className="py-3" data-testid="approve-links">
            <dt className="text-sm font-semibold">{t("itself.links")}</dt>
            <dd className="m-0 mt-0.5 flex flex-col gap-3 text-[13px] text-muted">
              {t("itself.linksBody")}
              <CopyField
                label={t("itself.linksAddress")}
                value={v.host}
                copy={t("itself.copy")}
                copied={t("itself.copied")}
              />
            </dd>
          </div>
        ) : null}
        {online ? (
          <div className="pt-3">
            <dt className="text-sm font-semibold">{t("itself.cards")}</dt>
            <dd className="m-0 mt-0.5 text-[13px] text-muted">
              {t(v.processor.keeps ? "itself.keeps" : "itself.keepsNot", {
                name: await processorName(v.processor.kind),
              })}{" "}
              <Link href="/settings/integrations" className="font-semibold text-accent underline">
                {t("itself.manage")}
              </Link>
            </dd>
          </div>
        ) : null}
      </dl>
    </Card>
  );
}
