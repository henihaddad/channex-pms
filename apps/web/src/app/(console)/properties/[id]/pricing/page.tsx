import { cache } from "react";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { AUTOMATED_RATE_SOURCES } from "@pms/core";
import { CheckedForm } from "@/components/checked-form";
import { ClientMessages } from "@/components/client-messages";
import { Dotted } from "@/components/dotted";
import {
  Alert,
  Card,
  Checkbox,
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
import { readPriceSettings } from "@/server/price-settings";
import { withPermission } from "@/server/with-permission";
import { clock, dateThere, day, daysFrom, elapsed, money } from "@/lib/format";
import { bpsToPercent, minorToDecimal } from "@/lib/amounts";
import { derivedChange } from "../../derived-label";
import { ImportForm } from "./import-form";
import { saveRateImportAction } from "./pricing.actions";

const loadPricing = withPermission(
  "yield_rule:read",
  {
    scope: "property",
    resolveScope: (propertyId: string) => ({ kind: "property", id: propertyId }),
    audit: false,
  },
  readPriceSettings,
);

const PROVIDER: Record<string, string> = {
  csv: "CSV",
  pricelabs: "PriceLabs",
  wheelhouse: "Wheelhouse",
};
/** Fields that only mean something once an engine is asked for its prices every night. */
const ENGINE_ONLY = "flex flex-col gap-3 group-has-[option[value=csv]:checked]/import:hidden";
/** What `runScheduledRateImports` notes when nobody has written the connection to an engine yet. */
const NO_ADAPTER = "no adapter installed";
/** The worker asks every scheduled engine at 02:40 UTC (spec 06 §6.5b, `rates.import`). */
function nextPull(now: Date): string {
  const at = new Date(now);
  at.setUTCHours(2, 40, 0, 0);
  if (at <= now) at.setUTCDate(at.getUTCDate() + 1);
  return at.toISOString();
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
 * come from and when, then the limits per rate plan and the nights that sit outside them.
 */
export default async function PricingPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const d = await load(id);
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
  const typed = (minor: number | null) => minorToDecimal(minor, d.currency);
  const now = new Date();
  const pull = nextPull(now);
  /** The nightly pull as the clock at the listing reads it. */
  const pullAt = clock(pull, d.timezone, locale);
  const pullDay = dateThere(pull, d.timezone) === d.today ? t("today") : t("tomorrow");
  const when = (iso: string) => {
    const date = dateThere(iso, d.timezone);
    const ago = daysFrom(date, d.today);
    const label = ago === 0 ? t("today") : ago === 1 ? t("yesterday") : day(date, locale);
    return `${label} ${clock(iso, d.timezone, locale)}`;
  };
  const limits = () => {
    const figures = {
      low: money(floor, d.currency, locale),
      high: money(ceiling, d.currency, locale),
    };
    if (floor === null && ceiling === null) return "—";
    return t(
      ceiling === null ? "limitsFrom" : floor === null ? "limitsTo" : "limitsBetween",
      figures,
    );
  };
  const sourceName = (src: string | null) => {
    if (src === null) return "—";
    if (src === "rate_import") return provider;
    if (src === "taken_over" || src === "taken_over_shut") return t("sourceTakenOver");
    return (AUTOMATED_RATE_SOURCES as readonly string[]).includes(src)
      ? t("sourceDefault")
      : t("sourceHand");
  };
  const rooms = new Set(d.plans.map((p) => p.room)).size > 1;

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

      {s.lastError?.startsWith(NO_ADAPTER) ? (
        <Alert
          tone="warning"
          title={t("noAdapter.title", { provider })}
          data-testid="import-last-error"
        >
          {t("noAdapter.body")}
        </Alert>
      ) : s.lastError ? (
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
          value={scheduled ? `${pullDay} ${pullAt}` : "—"}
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
            <Table cards="phone">
              <THead>
                <Tr>
                  <Th>{t("colPlan")}</Th>
                  <Th>{t("colLimits")}</Th>
                  <Th>{t("colToday")}</Th>
                </Tr>
              </THead>
              <TBody>
                {d.plans.map((p) => (
                  <Tr key={p.id} data-testid="rails-row">
                    <Td card="title">
                      <strong>{rooms ? p.room : p.title}</strong>
                      <span className="block text-xs text-muted">
                        <Dotted
                          parts={[
                            rooms && p.title,
                            p.parentTitle !== null && t("follows", { plan: p.parentTitle }),
                            p.derivedOption && derivedChange(p.derivedOption, d.currency, locale),
                          ]}
                        />
                      </span>
                    </Td>
                    <Td label={t("colLimits")}>{p.parentTitle === null ? limits() : "—"}</Td>
                    <Td label={t("colToday")}>
                      {money(p.todayRate, d.currency, locale)}
                      {p.todayRate !== null && p.parentTitle === null ? (
                        <span className="block text-xs text-muted">
                          {sourceName(p.todaySource)}
                        </span>
                      ) : null}
                      {p.outside ? (
                        <Chip size="sm" color="warning" className="mt-1">
                          {t("statusOutside")}
                        </Chip>
                      ) : null}
                    </Td>
                  </Tr>
                ))}
              </TBody>
            </Table>
          </Card>

          <Card title={t("outsideTitle")}>
            {floor === null && ceiling === null ? (
              <p className="text-sm text-muted">{t("outsideNoRails")}</p>
            ) : d.outside.length === 0 ? (
              <p className="text-sm text-muted">{t("outsideNone")}</p>
            ) : (
              <Table cards="phone">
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
                    <Tr key={`${o.plan} ${o.date}`}>
                      <Td card="title">
                        {day(o.date, locale)}
                        {d.ratePlans.length > 1 ? (
                          <span className="block text-xs text-muted">{o.plan}</span>
                        ) : null}
                      </Td>
                      <Td card="aside">{money(o.rate, d.currency, locale)}</Td>
                      <Td label={t("colRail")}>{money(o.limit, d.currency, locale)}</Td>
                      <Td card="meta">{o.low ? t("belowFloor") : t("aboveCeiling")}</Td>
                    </Tr>
                  ))}
                </TBody>
              </Table>
            )}
            <p className="mt-3 text-xs text-muted">{t("outsideNote")}</p>
          </Card>

          <ClientMessages namespaces={["pricing.import"]}>
            <ImportForm
              propertyId={id}
              currency={d.currency}
              today={d.today}
              ratePlans={d.ratePlans}
            />
          </ClientMessages>
        </div>

        <Card title={t("connectorTitle")}>
          <CheckedForm action={saveRateImportAction} className="group/import flex flex-col gap-3">
            <input type="hidden" name="propertyId" value={id} />
            <Select label={t("provider")} id="provider" name="provider" defaultValue={s.provider}>
              <option value="csv">{t("providerCsv")}</option>
              <option value="pricelabs">PriceLabs</option>
              <option value="wheelhouse">Wheelhouse</option>
            </Select>
            <div className={ENGINE_ONLY}>
              <Field
                label={t("providerRef")}
                name="providerRef"
                required={false}
                defaultValue={s.providerRef ?? ""}
                description={t("providerRefHint")}
              />
              <Select
                label={t("schedule")}
                id="schedule"
                name="schedule"
                defaultValue={s.enabled ? "nightly" : "manual"}
              >
                <option value="nightly">{t("scheduleNightly", { at: pullAt })}</option>
                <option value="manual">{t("scheduleManual")}</option>
              </Select>
              <Checkbox
                name="autoApply"
                defaultChecked={s.autoApply}
                description={t("autoApplyHint")}
              >
                {t("autoApply")}
              </Checkbox>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field
                label={t("floor", { currency: d.currency })}
                name="floor"
                inputMode="decimal"
                required={false}
                defaultValue={typed(floor)}
                testId="floor-minor"
              />
              <Field
                label={t("ceiling", { currency: d.currency })}
                name="ceiling"
                inputMode="decimal"
                required={false}
                defaultValue={typed(ceiling)}
                testId="ceiling-minor"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field
                label={t("maxChange")}
                name="maxChangePercent"
                inputMode="decimal"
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
          </CheckedForm>
        </Card>
      </div>
    </div>
  );
}
