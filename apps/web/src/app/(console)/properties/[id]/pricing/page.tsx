import { cache } from "react";
import { notFound } from "next/navigation";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import { AUTOMATED_RATE_SOURCES, type DerivedOption } from "@pms/core";
import { DrizzleRateImportRepository, rawRows, sql, type RateImportSettings } from "@pms/db";
import {
  Alert,
  Card,
  Chip,
  Field,
  Label,
  PageHeader,
  Select,
  Stat,
  SubmitButton,
  Table,
  TBody,
  Td,
  Th,
  THead,
  Tr,
  cn,
} from "@/components/ui";
import { container } from "@/server/container";
import { guard } from "@/server/guard";
import { planNames } from "@/server/rate-file";
import { withPermission } from "@/server/with-permission";
import { clock, day, dayThere, daysFrom, dotted, elapsed, instant, money } from "@/lib/format";
import { bpsToPercent, minorToDecimal } from "@/lib/amounts";
import { derivedChange } from "../../derived-label";
import { ImportForm } from "./import-form";
import { saveRateImportAction } from "./pricing.actions";

type PlanRow = {
  id: string;
  title: string;
  room: string;
  parentTitle: string | null;
  derivedOption: DerivedOption | null;
  /** Its own limits, or the listing's (YR-2). */
  floor: number | null;
  ceiling: number | null;
  todayRate: number | null;
  todaySource: string | null;
};

const loadPricing = withPermission<
  [string],
  {
    title: string;
    currency: string;
    timezone: string;
    /** The day it is at the property. */
    today: string;
    settings: RateImportSettings;
    ratePlans: Array<{ id: string; title: string }>;
    plans: PlanRow[];
    lastImport: { at: string; cellCount: number } | null;
    byHand: number;
    outside: Array<{ date: string; plan: string; rate: number; limit: number; low: boolean }>;
  } | null
>(
  "yield_rule:read",
  {
    scope: "property",
    resolveScope: (propertyId) => ({ kind: "property", id: propertyId }),
    audit: false,
  },
  async (ctx, propertyId) => {
    const [p] = await rawRows<{ title: string; currency: string; timezone: string }>(
      ctx.tx,
      sql`select title, currency, timezone from property where id = ${propertyId} and archived_at is null`,
    );
    if (!p) return null;
    const today = (await container()).clock.today(p.timezone).toString();
    const settings = await new DrizzleRateImportRepository(ctx.tx, ctx.orgId).get(propertyId);
    const automated = sql.join(
      AUTOMATED_RATE_SOURCES.map((s) => sql`${s}`),
      sql`, `,
    );
    const floor = sql`coalesce(rp.floor_minor, ${settings.guardRails.floorMinor ?? null}::bigint)`;
    const ceiling = sql`coalesce(rp.ceiling_minor, ${settings.guardRails.ceilingMinor ?? null}::bigint)`;
    const plans = await rawRows<PlanRow>(
      ctx.tx,
      sql`select rp.id, rp.title, rt.title as room, parent.title as "parentTitle", rp.derived_option as "derivedOption",
          ${floor} as floor, ${ceiling} as ceiling,
          (rd.values->>'rate')::bigint as "todayRate", rd.source as "todaySource"
        from rate_plan rp join room_type rt on rt.id = rp.room_type_id
        left join rate_plan parent on parent.id = rp.parent_rate_plan_id
        left join rate_day rd on rd.rate_plan_id = rp.id and rd.date = ${today}
        where rp.property_id = ${propertyId} and rp.archived_at is null
        order by rt.title, (rp.parent_rate_plan_id is not null), rp.title`,
    );
    const [last] = await rawRows<{ at: string; cellCount: number }>(
      ctx.tx,
      sql`select created_at::text as at, cell_count as "cellCount" from bulk_operation
        where property_id = ${propertyId} and input->>'kind' = 'rate_import' and state = 'applied'
        order by created_at desc limit 1`,
    );
    const [hand] = await rawRows<{ n: number }>(
      ctx.tx,
      sql`select count(*)::int as n from rate_day rd join rate_plan rp on rp.id = rd.rate_plan_id
        where rd.property_id = ${propertyId} and rp.parent_rate_plan_id is null and rd.date >= ${today}
          and rd.source not in (${automated})`,
    );
    const names = planNames(plans);
    const outside = await rawRows<{
      date: string;
      plan: string;
      rate: number;
      floor: number | null;
      ceiling: number | null;
    }>(
      ctx.tx,
      sql`select rd.date::text as date, rp.id as plan, (rd.values->>'rate')::bigint as rate,
          ${floor} as floor, ${ceiling} as ceiling
        from rate_day rd join rate_plan rp on rp.id = rd.rate_plan_id
        where rd.property_id = ${propertyId} and rp.parent_rate_plan_id is null
          and rd.date >= ${today} and rd.values ? 'rate'
          and ((rd.values->>'rate')::bigint < ${floor} or (rd.values->>'rate')::bigint > ${ceiling})
        order by rd.date limit 12`,
    );
    return {
      title: p.title,
      currency: p.currency,
      timezone: p.timezone,
      today,
      settings,
      ratePlans: plans
        .filter((x) => x.parentTitle === null)
        .map((x) => ({ id: x.id, title: names.get(x.id)! })),
      plans: plans.map((x) => ({
        ...x,
        todayRate: minor(x.todayRate),
        floor: minor(x.floor),
        ceiling: minor(x.ceiling),
      })),
      lastImport: last ?? null,
      byHand: hand?.n ?? 0,
      outside: outside.map((o) => {
        const rate = Number(o.rate);
        const low = o.floor !== null && rate < Number(o.floor);
        const plan = names.get(o.plan) ?? "";
        return { date: o.date, plan, rate, low, limit: Number(low ? o.floor : o.ceiling) };
      }),
    };
  },
);

/** The driver hands a bigint back as text. */
const minor = (x: number | null): number | null => (x === null ? null : Number(x));

const PROVIDER: Record<string, string> = {
  csv: "CSV",
  pricelabs: "PriceLabs",
  wheelhouse: "Wheelhouse",
};
/** Fields that only mean something once an engine is asked for its prices every night. */
const ENGINE_ONLY = "group-has-[option[value=csv]:checked]/import:hidden";
/** What `runScheduledRateImports` notes when nobody has written the connection to an engine yet. */
const NO_ADAPTER = "no adapter installed";
/** The worker asks every scheduled engine at 02:40 UTC (spec 06 §6.5b, `rates.import`). */
function nextPull(now: Date): Date {
  const at = new Date(now);
  at.setUTCHours(2, 40, 0, 0);
  if (at <= now) at.setUTCDate(at.getUTCDate() + 1);
  return at;
}

/** One load per request, shared by the title and the page. */
const load = cache((propertyId: string) => guard(() => loadPricing(propertyId)));

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [d, t] = await Promise.all([load(id), getTranslations("pricing")]);
  return { title: d ? `${t("title")} · ${d.title}` : t("title") };
}

/**
 * Rate import (spec 06 §6.5b): prices from PriceLabs, Wheelhouse or a spreadsheet, through
 * the guard rails and the same dry run and undo as a bulk edit. It leads with where prices
 * come from and when, then the rails per rate plan and the nights that sit outside them.
 */
export default async function PricingPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const d = await load(id);
  if (!d) notFound();
  const [t, tp, locale, messages] = await Promise.all([
    getTranslations("pricing"),
    getTranslations("properties"),
    getLocale(),
    getMessages(),
  ]);
  const s = d.settings;
  const refs = Object.keys(s.mapping);
  const provider = PROVIDER[s.provider] ?? s.provider;
  const scheduled = s.enabled && s.provider !== "csv";
  const floor = s.guardRails.floorMinor ?? null;
  const ceiling = s.guardRails.ceilingMinor ?? null;
  const major = (m: number | null) => minorToDecimal(m, d.currency);
  const now = new Date();
  /** The next pull, and the moment it happens on the property's clock. */
  const pull = nextPull(now);
  const pullAt = clock(pull.toISOString(), d.timezone, locale);
  const pullToday = dayThere(pull, d.timezone) === d.today;
  const when = (iso: string) => {
    const date = dayThere(instant(iso), d.timezone);
    const ago = daysFrom(date, d.today);
    const label = ago === 0 ? t("today") : ago === 1 ? t("yesterday") : day(date, locale);
    return `${label} ${clock(iso, d.timezone, locale)}`;
  };
  const rooms = new Set(d.plans.map((p) => p.room)).size;
  const limits = (low: number | null, high: number | null) => {
    const figures = { low: money(low, d.currency, locale), high: money(high, d.currency, locale) };
    if (low === null && high === null) return "—";
    return t(high === null ? "limitsFrom" : low === null ? "limitsTo" : "limitsBetween", figures);
  };
  const sourceName = (src: string | null) =>
    src === null
      ? "—"
      : src === "rate_import"
        ? provider
        : src === "derived"
          ? t("sourceDerived")
          : src === "yield_rule"
            ? t("sourceRules")
            : (AUTOMATED_RATE_SOURCES as readonly string[]).includes(src)
              ? t("sourceDefault")
              : t("sourceHand");

  return (
    <div className="space-y-5">
      <PageHeader
        crumb={[
          { href: "/properties", label: tp("title") },
          { href: `/properties/${id}`, label: d.title },
          { label: t("tabPricing") },
        ]}
        title={t("tabPricing")}
      />

      {s.lastError ? (
        s.lastError.startsWith(NO_ADAPTER) ? (
          <Alert
            tone="warning"
            title={t("noAdapter.title", { provider })}
            data-testid="import-last-error"
          >
            {t("noAdapter.body")}
          </Alert>
        ) : (
          <Alert tone="error" title={t("lastFailed")} data-testid="import-last-error">
            {s.lastError}
          </Alert>
        )
      ) : null}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat
          label={t("kpiSource")}
          value={provider}
          hint={scheduled ? t("kpiSourceScheduled", { at: pullAt }) : t("kpiSourceManual")}
          testId="import-state"
        />
        <Stat
          label={t("kpiLast")}
          value={d.lastImport ? when(d.lastImport.at) : "—"}
          hint={
            d.lastImport
              ? t("kpiLastHint", { n: d.lastImport.cellCount })
              : s.lastRunAt
                ? t("kpiLastChecked", { when: elapsed(s.lastRunAt, now, locale) })
                : t("kpiNever")
          }
        />
        <Stat
          label={t("kpiByHand")}
          value={String(d.byHand)}
          hint={t("kpiByHandHint", { h: s.holdHours })}
        />
        <Stat
          label={t("kpiNext")}
          value={scheduled ? `${pullToday ? t("today") : t("tomorrow")} ${pullAt}` : "—"}
          hint={
            scheduled ? (s.autoApply ? t("kpiNextAuto") : t("kpiNextReview")) : t("kpiNextManual")
          }
        />
      </div>

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_440px]">
        <div className="flex min-w-0 flex-col gap-5">
          <Card
            title={t("railsTitle")}
            actions={<span className="text-xs text-muted">{t("railsBody")}</span>}
          >
            <Table>
              <THead>
                <Tr>
                  <Th>{t("colPlan")}</Th>
                  <Th>{t("colLimits")}</Th>
                  <Th>{t("colToday")}</Th>
                </Tr>
              </THead>
              <TBody>
                {d.plans.map((p) => {
                  const derived = p.parentTitle !== null;
                  const outside =
                    !derived &&
                    p.todayRate !== null &&
                    ((p.floor !== null && p.todayRate < p.floor) ||
                      (p.ceiling !== null && p.todayRate > p.ceiling));
                  return (
                    <Tr key={p.id} data-testid="rails-row">
                      <Td>
                        <strong>{rooms > 1 ? p.room : p.title}</strong>
                        {derived || rooms > 1 ? (
                          <span className="block text-xs text-muted">
                            {dotted(
                              locale,
                              rooms > 1 && p.title,
                              derived && t("follows", { plan: p.parentTitle! }),
                              p.derivedOption && derivedChange(p.derivedOption, d.currency, locale),
                            )}
                          </span>
                        ) : null}
                      </Td>
                      <Td>{derived ? "—" : limits(p.floor, p.ceiling)}</Td>
                      <Td>
                        {money(p.todayRate, d.currency, locale)}
                        {p.todayRate !== null && !derived ? (
                          <span className="block text-xs text-muted">
                            {sourceName(p.todaySource)}
                          </span>
                        ) : null}
                        {outside ? (
                          <Chip size="sm" color="warning" className="mt-1">
                            {t("statusOutside")}
                          </Chip>
                        ) : null}
                      </Td>
                    </Tr>
                  );
                })}
              </TBody>
            </Table>
          </Card>

          <Card title={t("outsideTitle")}>
            {d.plans.every((p) => p.floor === null && p.ceiling === null) ? (
              <p className="text-sm text-muted">{t("outsideNoRails")}</p>
            ) : d.outside.length === 0 ? (
              <p className="text-sm text-muted">{t("outsideNone")}</p>
            ) : (
              <Table>
                <THead>
                  <Tr>
                    <Th>{t("colNight")}</Th>
                    <Th>{t("colPrice")}</Th>
                    <Th>{t("colRail")}</Th>
                    <Th>{t("colResult")}</Th>
                  </Tr>
                </THead>
                <TBody>
                  {d.outside.map((o) => (
                    <Tr key={`${o.plan}-${o.date}`}>
                      <Td>
                        {day(o.date, locale)}
                        {d.ratePlans.length > 1 ? (
                          <span className="block text-xs text-muted">{o.plan}</span>
                        ) : null}
                      </Td>
                      <Td>{money(o.rate, d.currency, locale)}</Td>
                      <Td>{money(o.limit, d.currency, locale)}</Td>
                      <Td>{o.low ? t("belowFloor") : t("aboveCeiling")}</Td>
                    </Tr>
                  ))}
                </TBody>
              </Table>
            )}
            <p className="mt-3 text-xs text-muted">{t("outsideNote")}</p>
          </Card>

          <NextIntlClientProvider
            locale={locale}
            messages={
              { system: messages.system, pricing: { import: messages.pricing.import } } as never
            }
          >
            <ImportForm propertyId={id} currency={d.currency} ratePlans={d.ratePlans} />
          </NextIntlClientProvider>
        </div>

        <Card title={t("connectorTitle")}>
          <form action={saveRateImportAction} className="group/import flex flex-col gap-3">
            <input type="hidden" name="propertyId" value={id} />
            <div>
              <Label htmlFor="provider">{t("provider")}</Label>
              <Select id="provider" name="provider" defaultValue={s.provider}>
                <option value="csv">{t("providerCsv")}</option>
                <option value="pricelabs">PriceLabs</option>
                <option value="wheelhouse">Wheelhouse</option>
              </Select>
            </div>
            <div className={cn("flex flex-col gap-3", ENGINE_ONLY)}>
              <Field
                label={t("providerRef")}
                name="providerRef"
                required={false}
                defaultValue={s.providerRef ?? ""}
                description={t("providerRefHint")}
              />
              <div>
                <Label htmlFor="schedule">{t("schedule")}</Label>
                <Select
                  id="schedule"
                  name="schedule"
                  defaultValue={s.enabled ? "nightly" : "manual"}
                >
                  <option value="nightly">{t("scheduleNightly", { at: pullAt })}</option>
                  <option value="manual">{t("scheduleManual")}</option>
                </Select>
              </div>
              <div>
                <Label className="flex items-center gap-2 font-normal">
                  <input type="checkbox" name="autoApply" defaultChecked={s.autoApply} />
                  {t("autoApply")}
                </Label>
                <p className="mt-1 text-xs text-muted">{t("autoApplyHint")}</p>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field
                label={t("floor")}
                name="floor"
                unit={d.currency}
                required={false}
                defaultValue={major(floor)}
                testId="floor-minor"
              />
              <Field
                label={t("ceiling")}
                name="ceiling"
                unit={d.currency}
                required={false}
                defaultValue={major(ceiling)}
                testId="ceiling-minor"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field
                label={t("maxChange")}
                name="maxChangePercent"
                unit="%"
                required={false}
                defaultValue={bpsToPercent(s.guardRails.maxChangeBps)}
                testId="max-change"
              />
              <Field
                label={t("holdHours")}
                name="holdHours"
                type="number"
                min={0}
                required={false}
                defaultValue={s.holdHours}
              />
            </div>
            <p className="-mt-1 text-xs text-muted">{t("holdHoursHint")}</p>
            {refs.length > 0 ? (
              <div>
                <p className="mb-2 text-sm font-medium">{t("mapping")}</p>
                <div className="grid gap-2" data-testid="listing-mapping">
                  {refs.map((ref) => (
                    <div key={ref}>
                      <Label htmlFor={`map.${ref}`}>{ref || t("allRows")}</Label>
                      <Select id={`map.${ref}`} name={`map.${ref}`} defaultValue={s.mapping[ref]}>
                        <option value="">—</option>
                        {d.ratePlans.map((rp) => (
                          <option key={rp.id} value={rp.id}>
                            {rp.title}
                          </option>
                        ))}
                      </Select>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
            <div>
              <SubmitButton testId="save-pricing" pendingLabel={t("saving")}>
                {t("save")}
              </SubmitButton>
            </div>
          </form>
        </Card>
      </div>
    </div>
  );
}
