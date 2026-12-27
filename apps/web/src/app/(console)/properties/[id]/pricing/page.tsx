import { cache } from "react";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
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
} from "@/components/ui";
import { guard } from "@/server/guard";
import { withPermission } from "@/server/with-permission";
import { clock, day, elapsed, money } from "@/lib/format";
import { minorToDecimal } from "@/lib/amounts";
import { derivedChange } from "../../derived-label";
import { ImportForm } from "./import-form";
import { saveRateImportAction } from "./pricing.actions";

type PlanRow = {
  id: string;
  title: string;
  parentTitle: string | null;
  derivedOption: DerivedOption | null;
  /** Its own limits, or the listing's (YR-2). */
  floor: number | null;
  ceiling: number | null;
  todayRate: number | null;
  todaySource: string | null;
};

const loadPricing = withPermission<
  [{ propertyId: string; today: string }],
  {
    title: string;
    currency: string;
    timezone: string;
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
    resolveScope: (i) => ({ kind: "property", id: i.propertyId }),
    audit: false,
  },
  async (ctx, { propertyId, today }) => {
    const [p] = await rawRows<{ title: string; currency: string; timezone: string }>(
      ctx.tx,
      sql`select title, currency, timezone from property where id = ${propertyId} and archived_at is null`,
    );
    if (!p) return null;
    const settings = await new DrizzleRateImportRepository(ctx.tx, ctx.orgId).get(propertyId);
    const automated = sql.join(
      AUTOMATED_RATE_SOURCES.map((s) => sql`${s}`),
      sql`, `,
    );
    const floor = sql`coalesce(rp.floor_minor, ${settings.guardRails.floorMinor ?? null}::bigint)`;
    const ceiling = sql`coalesce(rp.ceiling_minor, ${settings.guardRails.ceilingMinor ?? null}::bigint)`;
    const plans = await rawRows<PlanRow>(
      ctx.tx,
      sql`select rp.id, rp.title, parent.title as "parentTitle", rp.derived_option as "derivedOption",
          ${floor} as floor, ${ceiling} as ceiling,
          (rd.values->>'rate')::bigint as "todayRate", rd.source as "todaySource"
        from rate_plan rp left join rate_plan parent on parent.id = rp.parent_rate_plan_id
        left join rate_day rd on rd.rate_plan_id = rp.id and rd.date = ${today}
        where rp.property_id = ${propertyId} and rp.archived_at is null
        order by (rp.parent_rate_plan_id is not null), rp.title`,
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
    const outside = await rawRows<{
      date: string;
      plan: string;
      rate: number;
      floor: number | null;
      ceiling: number | null;
    }>(
      ctx.tx,
      sql`select rd.date::text as date, rp.title as plan, (rd.values->>'rate')::bigint as rate,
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
      settings,
      ratePlans: plans
        .filter((x) => x.parentTitle === null)
        .map((x) => ({ id: x.id, title: x.title })),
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
        return { date: o.date, plan: o.plan, rate, low, limit: Number(low ? o.floor : o.ceiling) };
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
/** The worker pulls every scheduled engine at 02:40 UTC (spec 06 §6.5b, `rates.import`); shown in the property's time zone. */
const PULL_AT = "02:40";

const today = () => new Date().toISOString().slice(0, 10);
/** One load per request, shared by the title and the page. */
const load = cache((propertyId: string, night: string) =>
  guard(() => loadPricing({ propertyId, today: night })),
);

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [d, t] = await Promise.all([load(id, today()), getTranslations("pricing")]);
  return { title: d ? `${t("title")} · ${d.title}` : t("title") };
}

/**
 * Rate import (spec 06 §6.5b): prices from PriceLabs, Wheelhouse or a spreadsheet, through
 * the guard rails and the same dry run and undo as a bulk edit. It leads with where prices
 * come from and when, then the rails per rate plan and the nights that sit outside them.
 */
export default async function PricingPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const todayIso = today();
  const d = await load(id, todayIso);
  if (!d) notFound();
  const [t, tp, locale] = await Promise.all([
    getTranslations("pricing"),
    getTranslations("properties"),
    getLocale(),
  ]);
  const s = d.settings;
  const refs = Object.keys(s.mapping);
  const provider = PROVIDER[s.provider] ?? s.provider;
  const scheduled = s.enabled && s.provider !== "csv";
  const floor = s.guardRails.floorMinor ?? null;
  const ceiling = s.guardRails.ceilingMinor ?? null;
  const major = (m: number | null) => minorToDecimal(m, d.currency);
  const now = new Date();
  const pullToday = `${todayIso}T${PULL_AT}:00Z`;
  /** The nightly pull as the clock in the property reads it. */
  const pullAt = clock(pullToday, d.timezone, locale);
  const nextPullToday = now.toISOString() < pullToday;
  const when = (iso: string) => {
    const date = iso.slice(0, 10);
    const label =
      date === todayIso
        ? t("today")
        : date === new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10)
          ? t("yesterday")
          : day(date, locale);
    return `${label} ${clock(iso, d.timezone, locale)}`;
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
        <Alert tone="error" title={t("lastFailed")} data-testid="import-last-error">
          {s.lastError}
        </Alert>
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
          value={scheduled ? `${nextPullToday ? t("today") : t("tomorrow")} ${pullAt}` : "—"}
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
                  <Th>{t("colFloor")}</Th>
                  <Th>{t("colCeiling")}</Th>
                  <Th>{t("colToday")}</Th>
                  <Th>{t("colSource")}</Th>
                  <Th>{t("colImported")}</Th>
                  <Th>{t("colStatus")}</Th>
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
                        <strong>{p.title}</strong>
                        {derived && p.derivedOption ? (
                          <span className="block text-xs text-muted">
                            {t("derivedFrom", {
                              change: derivedChange(p.derivedOption, d.currency, locale),
                            })}
                          </span>
                        ) : null}
                      </Td>
                      <Td>{derived ? "—" : money(p.floor, d.currency, locale)}</Td>
                      <Td>{derived ? "—" : money(p.ceiling, d.currency, locale)}</Td>
                      <Td>{money(p.todayRate, d.currency, locale)}</Td>
                      <Td>{sourceName(p.todaySource)}</Td>
                      <Td>
                        {!derived && p.todaySource === "rate_import" && d.lastImport
                          ? t("ago", { when: elapsed(d.lastImport.at, now, locale) })
                          : "—"}
                      </Td>
                      <Td>
                        {derived ? (
                          <Chip size="sm">{t("follows", { plan: p.parentTitle! })}</Chip>
                        ) : outside ? (
                          <Chip size="sm" color="warning">
                            {t("statusOutside")}
                          </Chip>
                        ) : p.floor === null && p.ceiling === null ? (
                          <Chip size="sm">{t("statusNoRails")}</Chip>
                        ) : (
                          <Chip size="sm" color="success">
                            {t("statusOk")}
                          </Chip>
                        )}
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

          <ImportForm
            propertyId={id}
            ratePlans={d.ratePlans}
            labels={{
              heading: t("importTitle"),
              intro: t("importBody", { currency: d.currency }),
              paste: t("paste"),
              dryRun: t("dryRun"),
              running: t("running"),
              apply: t("apply"),
              override: t("override"),
              nothingRead: t("nothingRead"),
              cells: t("cells"),
              noChange: t("noChange"),
              applied: t("appliedTitle"),
              undo: t("undo"),
              refused: t("refused"),
              unmapped: t("unmapped"),
              held: t("held"),
              outside: t("outside"),
              parseErrors: t("parseErrors"),
              readColumns: t("readColumns"),
              before: t("before"),
              after: t("after"),
              mapTitle: t("mapFirstTitle"),
              mapBody: t("mapFirstBody"),
              allRows: t("allRows"),
              saveMapping: t("saveMapping"),
            }}
          />
        </div>

        <Card title={t("connectorTitle")}>
          <form action={saveRateImportAction} className="flex flex-col gap-3">
            <input type="hidden" name="propertyId" value={id} />
            <div>
              <Label htmlFor="provider">{t("provider")}</Label>
              <Select id="provider" name="provider" defaultValue={s.provider}>
                <option value="csv">{t("providerCsv")}</option>
                <option value="pricelabs">PriceLabs</option>
                <option value="wheelhouse">Wheelhouse</option>
              </Select>
            </div>
            <Field
              label={t("providerRef")}
              name="providerRef"
              required={false}
              defaultValue={s.providerRef ?? ""}
              description={t("providerRefHint")}
            />
            <div>
              <Label htmlFor="schedule">{t("schedule")}</Label>
              <Select id="schedule" name="schedule" defaultValue={s.enabled ? "nightly" : "manual"}>
                <option value="nightly">{t("scheduleNightly", { at: pullAt })}</option>
                <option value="manual">{t("scheduleManual")}</option>
              </Select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field
                label={t("floor", { currency: d.currency })}
                name="floor"
                required={false}
                defaultValue={major(floor)}
                testId="floor-minor"
              />
              <Field
                label={t("ceiling", { currency: d.currency })}
                name="ceiling"
                required={false}
                defaultValue={major(ceiling)}
                testId="ceiling-minor"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field
                label={t("maxChange")}
                name="maxChangePercent"
                type="number"
                min={0}
                required={false}
                defaultValue={
                  s.guardRails.maxChangeBps == null ? "" : s.guardRails.maxChangeBps / 100
                }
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
            <Label className="flex items-center gap-2 font-normal">
              <input type="checkbox" name="autoApply" defaultChecked={s.autoApply} />
              {t("autoApply")}
            </Label>
            <p className="-mt-1 text-xs text-muted">{t("autoApplyHint")}</p>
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
