import Link from "@/components/link";
import { getLocale, getTranslations } from "next-intl/server";
import { priceUnit, type DerivedOption, type PriceRounding } from "@pms/core";
import {
  dayThere,
  DrizzlePricingDefaultsRepository,
  DrizzleRateImportRepository,
  DrizzleSeasonRepository,
  DrizzleSmartPricingRepository,
  rawRows,
  sql,
  type RateImportSettings,
  type SeasonRow,
} from "@pms/db";
import {
  Card,
  Chip,
  EmptyState,
  LinkButton,
  PageHeader,
  SubmitButton,
  Table,
  TBody,
  Td,
  Th,
  THead,
  Tr,
} from "@/components/ui";
import { feesOverview } from "@/server/fees";
import { rulePlaces } from "@/server/booking-rules";
import { guard } from "@/server/guard";
import { listingToday } from "@/server/portfolio-day";
import { withPermission } from "@/server/with-permission";
import { channelName } from "@/lib/channels";
import { currencySign, dayMonth, dayMonthYear, money, percent, signed, onward } from "@/lib/format";
import { derivedChange } from "../../properties/derived-label";
import { savePricingDefaultsAction } from "../calendar.actions";
import { FutureNights } from "./future-nights";
import { NavSelect } from "./nav-select";
import { priceInput } from "@/components/calendar-price";
import { MarkupChip, markupList } from "@/components/fees/markup";
import { CheckedForm } from "@/components/checked-form";
import type { FeePlace } from "@/components/fees/types";
import { discountList, feeList, taxList } from "@/components/fees/words";
import type { RulePlace } from "@/components/rules/types";
import { ruleList } from "@/components/rules/words";

type Plan = {
  id: string;
  title: string;
  propertyId: string;
  propertyTitle: string;
  currency: string;
};

const loadSettings = withPermission<
  [{ propertyId?: string; ratePlanId?: string }],
  {
    plans: Plan[];
    plan: Plan | null;
    data: {
      /** The day it is at the listing. */
      today: string;
      derived: Array<{
        title: string;
        option: DerivedOption | null;
      }>;
      stats: {
        weekday: number | null;
        weekend: number | null;
        minStay: number | null;
        maxStay: number | null;
        horizonEnd: string | null;
        cta: number[];
        ctd: number[];
      };
      rounding: PriceRounding;
      charges: FeePlace;
      booking: RulePlace;
      imports: RateImportSettings;
      smart: "off" | "suggest" | "autopilot";
      seasons: SeasonRow[];
      promos: Array<{
        code: string;
        kind: string;
        value: number;
        validFrom: string | null;
        validTo: string | null;
        stayFrom: string | null;
        stayTo: string | null;
        uses: number;
        active: boolean;
      }>;
      taxes: Array<{
        title: string;
        taxes: Array<{ name: string; rate: number; logic: string; isInclusive: boolean }>;
      }>;
      /** With the day of the last push, as it was at the listing. */
      connections: Array<{ adapterCode: string; state: string; lastPushOn: string | null }>;
    } | null;
  }
>("yield_rule:read", { scope: "organization", audit: false }, async (ctx, q) => {
  const plans = await rawRows<Plan>(
    ctx.tx,
    sql`select rp.id, rp.title, rp.property_id as "propertyId", p.title as "propertyTitle", p.currency
      from rate_plan rp join property p on p.id = rp.property_id
      where rp.archived_at is null and rp.parent_rate_plan_id is null and p.archived_at is null and p.state <> 'archived'
      order by p.title, rp.created_at, rp.id`,
  );
  const plan =
    plans.find((p) => p.id === q.ratePlanId) ??
    plans.find((p) => p.propertyId === q.propertyId) ??
    plans[0] ??
    null;
  if (!plan) return { plans, plan: null, data: null };
  const pid = plan.propertyId;
  const today = await listingToday(ctx, pid);
  const [stats] = await rawRows<{
    weekday: number | null;
    weekend: number | null;
    min_stay: number | null;
    max_stay: number | null;
    horizon_end: string | null;
  }>(
    ctx.tx,
    sql`select
      percentile_disc(0.5) within group (order by (values->>'rate')::bigint) filter (where extract(isodow from date) not in (5, 6) and values ? 'rate') as weekday,
      percentile_disc(0.5) within group (order by (values->>'rate')::bigint) filter (where extract(isodow from date) in (5, 6) and values ? 'rate') as weekend,
      mode() within group (order by coalesce((values->>'minStay')::int, 1)) as min_stay,
      mode() within group (order by (values->>'maxStay')::int) filter (where (values->>'maxStay')::int > 0) as max_stay,
      (select max(date)::text from rate_day where rate_plan_id = ${plan.id}) as horizon_end
      from rate_day where rate_plan_id = ${plan.id} and date between ${today}::date and ${today}::date + 90`,
  );
  const week = await rawRows<{ d: number; cta: boolean; ctd: boolean }>(
    ctx.tx,
    sql`select extract(isodow from date)::int as d,
        bool_and(coalesce((values->>'closedToArrival')::boolean, false)) as cta,
        bool_and(coalesce((values->>'closedToDeparture')::boolean, false)) as ctd
      from rate_day where rate_plan_id = ${plan.id} and date between ${today}::date and ${today}::date + 90 group by 1`,
  );
  const { places } = await feesOverview(ctx, [pid]);
  return {
    plans,
    plan,
    data: {
      today,
      derived: await rawRows(
        ctx.tx,
        sql`select title, derived_option as option from rate_plan where parent_rate_plan_id = ${plan.id} and archived_at is null order by title`,
      ),
      stats: {
        weekday: stats?.weekday == null ? null : Number(stats.weekday),
        weekend: stats?.weekend == null ? null : Number(stats.weekend),
        minStay: stats?.min_stay ?? null,
        maxStay: stats?.max_stay ?? null,
        horizonEnd: stats?.horizon_end ?? null,
        cta: week.filter((w) => w.cta).map((w) => w.d),
        ctd: week.filter((w) => w.ctd).map((w) => w.d),
      },
      rounding: (await new DrizzlePricingDefaultsRepository(ctx.tx).get(pid)).rounding,
      charges: places[0]!,
      booking: (await rulePlaces(ctx, [pid]))[0]!,
      imports: await new DrizzleRateImportRepository(ctx.tx, ctx.orgId).get(pid),
      smart:
        (
          await new DrizzleSmartPricingRepository(ctx.tx, ctx.orgId).plans({ ratePlanId: plan.id })
        )[0]?.settings.mode ?? "off",
      seasons: await new DrizzleSeasonRepository(ctx.tx, ctx.orgId).list(pid),
      promos: await rawRows(
        ctx.tx,
        sql`select code, kind, value, valid_from::text as "validFrom", valid_to::text as "validTo", stay_from::text as "stayFrom", stay_to::text as "stayTo", uses, active
          from promo_code where property_id = ${pid} or property_id is null order by active desc, created_at desc limit 20`,
      ),
      taxes: await rawRows(
        ctx.tx,
        sql`select title, taxes from tax_set where property_id = ${pid} order by title`,
      ),
      connections: await rawRows(
        ctx.tx,
        sql`select c.adapter_code as "adapterCode", c.state, ${dayThere(sql`c.last_push_at`)}::text as "lastPushOn"
          from channel_connection c join property p on p.id = c.property_id
          where c.property_id = ${pid} and c.archived_at is null order by c.adapter_code`,
      ),
    },
  };
});

const NAV = ["pricing", "fees", "promotions", "availability", "trip", "sync"] as const;

/**
 * Pricing & availability (spec 06 §6.6), reached from the calendar's gear: what every
 * night of one rate plan starts from. Prices and stay limits apply to future nights
 * through a dry run and an undo; who proposes prices is smart pricing (§6.5c), or an outside
 * engine where one is connected; fees, discounts, taxes and what each channel adds have their own
 * page (spec 10 §10.2b) and are only shown here.
 */
export async function generateMetadata() {
  const t = await getTranslations("calendar.settings");
  return { title: t("title") };
}

export default async function PricingSettingsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const sp = await searchParams;
  const [t, tc, tf, tw, tr, ts, locale] = await Promise.all([
    getTranslations("calendar.settings"),
    getTranslations("calendar"),
    getTranslations("feesPage"),
    getTranslations("fees"),
    getTranslations("rulesPage"),
    getTranslations("stays"),
    getLocale(),
  ]);
  const {
    plans,
    plan,
    data: d,
  } = await guard(() => loadSettings({ propertyId: sp.propertyId, ratePlanId: sp.ratePlanId }));
  if (!plan || !d)
    return (
      <div className="space-y-5">
        <PageHeader
          title={t("title")}
          crumb={[{ href: "/calendar", label: tc("title") }, { label: t("title") }]}
        />
        <Card>
          <EmptyState
            title={tc("emptyTitle")}
            description={tc("emptyBody")}
            action={
              <LinkButton href="/properties/new" variant="primary">
                {tc("addProperty")}
              </LinkButton>
            }
          />
        </Card>
      </div>
    );
  const { today } = d;
  const cur = plan.currency;
  const symbol = currencySign(cur, locale);
  // a price as its field shows it: the locale's decimal mark, the currency's exponent, no float
  const major = (minor: number | null | undefined) =>
    minor == null ? "" : priceInput(minor, cur, locale);
  // the import's own switches show only where an outside engine is connected
  const engine = d.imports.enabled && d.imports.providerRef !== null;
  const tipsMode = !d.imports.enabled ? "off" : d.imports.autoApply ? "auto" : "suggest";
  const fullDays = tc("weekdayNames").split(",");
  const isoName = (iso: number) => fullDays[iso - 1]!;
  const futureLabels = {
    preview: t("preview"),
    apply: tc.raw("apply") as string,
    cancel: tc("cancel"),
    undo: tc("undo"),
    wouldChange: t.raw("wouldChange") as string,
    applied: tc.raw("applied") as string,
    undone: tc("undone"),
    nothing: t("nothing"),
    invalid: t("invalid"),
    failed: t("failed"),
  };
  const row =
    "grid items-center gap-2 border-b border-default py-3 sm:grid-cols-[236px_minmax(0,1fr)]";
  const input =
    "h-[42px] w-[120px] rounded-xl border border-border bg-surface px-3.5 text-sm outline-none focus:ring-2 focus:ring-accent";
  const link = "font-semibold text-accent hover:underline";
  const select =
    "h-[42px] w-full max-w-[600px] rounded-xl border border-border bg-surface px-3.5 text-sm";
  const label = (title: string, hint?: string) => (
    <span className="text-sm font-semibold">
      {title}
      {hint ? <span className="block text-xs font-normal text-muted">{hint}</span> : null}
    </span>
  );
  const promoStatus = (p: (typeof d.promos)[number]): [string, "success" | "info" | "default"] =>
    !p.active
      ? [t("promoOff"), "default"]
      : p.validFrom && p.validFrom > today
        ? [t("promoScheduled"), "info"]
        : p.validTo && p.validTo < today
          ? [t("promoEnded"), "default"]
          : [p.uses > 0 ? t("promoRunningUses", { n: p.uses }) : t("promoRunning"), "success"];
  const short = (iso: string) => dayMonth(iso, locale);

  return (
    <div className="space-y-5">
      <PageHeader
        title={t("title")}
        crumb={[
          { href: "/calendar", label: tc("title") },
          { href: `/calendar?propertyId=${plan.propertyId}`, label: plan.propertyTitle },
          { label: t("title") },
        ]}
      />
      <div className="grid items-start gap-6 lg:grid-cols-[220px_minmax(0,1fr)]">
        <nav
          aria-label={t("title")}
          className="flex gap-1 overflow-x-auto lg:sticky lg:top-4 lg:flex-col"
        >
          {NAV.map((n) => (
            <a
              key={n}
              href={`#${n}`}
              className="rounded-xl px-3 py-2.5 text-sm whitespace-nowrap text-muted no-underline hover:bg-surface hover:text-foreground"
            >
              {t(`nav.${n}`)}
            </a>
          ))}
        </nav>
        <CheckedForm action={savePricingDefaultsAction} className="flex min-w-0 flex-col gap-5">
          <input type="hidden" name="propertyId" value={plan.propertyId} />
          <div className="flex flex-wrap items-center gap-3">
            <NavSelect
              label={t("ratePlan")}
              value={plan.id}
              options={plans.map((p) => ({
                value: p.id,
                label: `${p.propertyTitle} · ${p.title}`,
                href: `/calendar/settings?ratePlanId=${p.id}`,
              }))}
            />
            <span className="text-xs text-muted">{t("lead")}</span>
          </div>

          <Card title={t("nav.pricing")} id="pricing" className="scroll-mt-4">
            <FutureNights
              propertyId={plan.propertyId}
              ratePlanId={plan.id}
              from={today}
              to={d.stats.horizonEnd ?? today}
              symbol={symbol}
              currency={cur}
              labels={futureLabels}
              testId="future-prices"
              fields={[
                {
                  name: "base",
                  label: t("base"),
                  hint: t("baseHint"),
                  value: major(d.stats.weekday),
                  kind: "money",
                  days: ["mo", "tu", "we", "th", "su"],
                },
                {
                  name: "weekend",
                  label: t("weekend"),
                  hint: t("weekendHint"),
                  value: major(d.stats.weekend),
                  kind: "money",
                  days: ["fr", "sa"],
                },
              ]}
            />
            <div className={row}>
              {label(t("smart"), t("smartHint"))}
              <span className="flex flex-wrap items-center gap-3 text-sm">
                <Chip
                  size="sm"
                  color={
                    d.smart === "autopilot"
                      ? "success"
                      : d.smart === "suggest"
                        ? "accent"
                        : "default"
                  }
                >
                  {t(`smartMode.${d.smart}`)}
                </Chip>
                <Link href={`/calendar/pricing/${plan.id}`} className={link}>
                  {t("smartOpen")}
                </Link>
              </span>
            </div>
            <div className={row}>
              {label(t("rounding"), t("roundingHint"))}
              <select
                name="rounding"
                defaultValue={d.rounding === "five" ? "five" : "unit"}
                className={select}
              >
                {/* suggested prices are whole ones either way */}
                {(["unit", "five"] as const).map((r) => (
                  <option key={r} value={r}>
                    {t("roundTo", { price: money(priceUnit(cur, r), cur, locale) })}
                  </option>
                ))}
              </select>
            </div>
            {engine ? (
              <>
                <div className={row}>
                  {label(t("tips"), t("tipsHint"))}
                  <select name="tips" defaultValue={tipsMode} className={select}>
                    <option value="suggest">{t("tipsSuggest")}</option>
                    <option value="auto">{t("tipsAuto")}</option>
                    <option value="off">{t("tipsOff")}</option>
                  </select>
                </div>
                <div className={row}>
                  {label(t("rails"), t("railsHint"))}
                  <span className="flex items-center gap-2">
                    <input
                      name="floor"
                      aria-label={t("floor")}
                      className={input}
                      placeholder="—"
                      defaultValue={
                        d.imports.guardRails.floorMinor == null
                          ? ""
                          : `${symbol}${major(d.imports.guardRails.floorMinor)}`
                      }
                    />
                    <span className="text-muted">{t("to")}</span>
                    <input
                      name="ceiling"
                      aria-label={t("ceiling")}
                      className={input}
                      placeholder="—"
                      defaultValue={
                        d.imports.guardRails.ceilingMinor == null
                          ? ""
                          : `${symbol}${major(d.imports.guardRails.ceilingMinor)}`
                      }
                    />
                  </span>
                </div>
              </>
            ) : null}
            <div className={row}>
              {label(t("derived"))}
              <span className="text-sm">
                {d.derived.length === 0
                  ? t("noDerived")
                  : d.derived
                      .map((x) =>
                        x.option
                          ? `${x.title} = ${plan.title} ${derivedChange(x.option, cur, locale)}`
                          : x.title,
                      )
                      .join(" · ")}{" "}
                ·{" "}
                <Link href={`/properties/${plan.propertyId}`} className={link}>
                  {t("edit")}
                </Link>
              </span>
            </div>
          </Card>

          <Card
            title={t("nav.fees")}
            id="fees"
            className="scroll-mt-4"
            actions={
              <LinkButton
                href={`/calendar/fees?propertyId=${plan.propertyId}`}
                variant="secondary"
                size="sm"
              >
                {t("feesChange")}
              </LinkButton>
            }
          >
            {[
              { key: "fees", items: feeList(d.charges.fees, cur, tw, locale) },
              { key: "discounts", items: discountList(d.charges.discounts, tf, locale) },
              { key: "taxes", items: taxList(d.charges.taxes, cur, tf, locale) },
              { key: "adds.title", items: markupList(d.charges.adds, locale) },
            ].map((x) => (
              <div key={x.key} className={row}>
                {label(tf(x.key))}
                <span
                  className={`flex flex-wrap items-center gap-2 text-sm ${x.items.length === 0 ? "text-muted" : ""}`}
                >
                  {x.items.length === 0 ? t("none") : x.items.join(" · ")}
                  {x.key === "adds.title" ? <MarkupChip adds={d.charges.adds} /> : null}
                </span>
              </div>
            ))}
            {d.taxes.map((x) => (
              <div key={x.title} className={row}>
                {label(x.title, t("taxSetHint"))}
                <span className="text-sm">
                  {x.taxes
                    .map(
                      (tx) =>
                        `${tx.name} ${tx.logic === "percent" ? `${String(tx.rate)}%` : money(tx.rate, cur, locale)}${tx.isInclusive ? ` ${t("included")}` : ""}`,
                    )
                    .join(" · ")}
                </span>
              </div>
            ))}
          </Card>

          <Card
            title={t("nav.promotions")}
            id="promotions"
            className="scroll-mt-4"
            actions={
              <LinkButton
                href={`/properties/${plan.propertyId}/booking-engine`}
                variant="secondary"
                size="sm"
              >
                + {t("newPromotion")}
              </LinkButton>
            }
          >
            {d.promos.length === 0 ? (
              <p className="text-sm text-muted">{t("noPromotions")}</p>
            ) : (
              <Table cards="phone">
                <THead>
                  <Tr>
                    <Th>{t("promotion")}</Th>
                    <Th>{t("nights")}</Th>
                    <Th>{t("discount")}</Th>
                    <Th>{t("channels")}</Th>
                    <Th>{t("status")}</Th>
                  </Tr>
                </THead>
                <TBody>
                  {d.promos.map((p) => {
                    const [s, tone] = promoStatus(p);
                    return (
                      <Tr key={p.code}>
                        <Td className="font-semibold" card="title">
                          {p.code}
                        </Td>
                        <Td card="meta">
                          {p.stayFrom || p.stayTo
                            ? `${p.stayFrom ? short(p.stayFrom) : "…"} ${onward(locale)} ${p.stayTo ? short(p.stayTo) : "…"}`
                            : t("anyNight")}
                        </Td>
                        <Td label={t("discount")}>
                          {signed(
                            -1,
                            p.kind === "percent"
                              ? percent(p.value, { ratio: false, locale })
                              : money(p.value, cur, locale),
                            locale,
                          )}{" "}
                          · {t("code", { code: p.code })}
                        </Td>
                        <Td label={t("channels")}>{ts("direct")}</Td>
                        <Td card="aside">
                          <Chip color={tone === "info" ? "accent" : tone} size="sm">
                            {s}
                          </Chip>
                        </Td>
                      </Tr>
                    );
                  })}
                </TBody>
              </Table>
            )}
          </Card>

          <Card
            title={t("nav.availability")}
            id="availability"
            className="scroll-mt-4"
            actions={
              <LinkButton
                href={`/calendar/rules?propertyId=${plan.propertyId}`}
                variant="secondary"
                size="sm"
              >
                {t("feesChange")}
              </LinkButton>
            }
          >
            <div className={row}>
              {label(tr("title"))}
              <span className="text-sm">
                {ruleList(d.booking.rules, (k, v) => tr(k, v)).join(" · ") || tr("none")}
              </span>
            </div>
            <div className={row}>
              {label(tr("bookable"))}
              <span className="text-sm">
                {d.booking.last !== null && d.booking.first <= d.booking.last
                  ? tr("fromTo", {
                      first: short(d.booking.first),
                      last: dayMonthYear(d.booking.last, locale),
                    })
                  : tr("notBookable")}
              </span>
            </div>
            <div className={row}>
              {label(t("checkIn"))}
              <span className="text-sm">
                {d.stats.cta.length === 0
                  ? t("everyDay")
                  : t("allBut", { days: d.stats.cta.map(isoName).join(", ") })}
              </span>
            </div>
            <div className={row}>
              {label(t("checkOut"))}
              <span className="text-sm">
                {d.stats.ctd.length === 0
                  ? t("everyDay")
                  : t("allBut", { days: d.stats.ctd.map(isoName).join(", ") })}
              </span>
            </div>
            <p className="mt-3 text-xs text-muted">{t("availabilityNote")}</p>
          </Card>

          <Card title={t("nav.trip")} id="trip" className="scroll-mt-4">
            <FutureNights
              propertyId={plan.propertyId}
              ratePlanId={plan.id}
              from={today}
              to={d.stats.horizonEnd ?? today}
              symbol={symbol}
              currency={cur}
              labels={futureLabels}
              testId="future-stay"
              fields={[
                {
                  name: "minStay",
                  label: t("minNights"),
                  value: String(d.stats.minStay ?? 1),
                  kind: "nights",
                },
                {
                  name: "maxStay",
                  label: t("maxNights"),
                  value: d.stats.maxStay == null ? "" : String(d.stats.maxStay),
                  kind: "nights",
                },
              ]}
            />
            <div className={row}>
              {label(t("perSeason"))}
              <span className="text-sm">
                {d.seasons.length === 0 ? t("noSeasons") : d.seasons.map((s) => s.name).join(" · ")}{" "}
                ·{" "}
                <Link href={`/calendar?view=year&propertyId=${plan.propertyId}`} className={link}>
                  {tc("seasons")}
                </Link>
              </span>
            </div>
          </Card>

          <Card title={t("nav.sync")} id="sync" className="scroll-mt-4">
            {d.connections.length === 0 ? (
              <p className="text-sm text-muted">
                {t("noChannels")}{" "}
                <Link href="/channels" className={link}>
                  {t("connect")}
                </Link>
              </p>
            ) : (
              d.connections.map((c) => (
                <div key={c.adapterCode} className={row}>
                  {label(channelName(c.adapterCode))}
                  <span className="flex items-center gap-2 text-sm">
                    <Chip
                      color={
                        c.state === "active"
                          ? "success"
                          : c.state === "error"
                            ? "danger"
                            : "default"
                      }
                      size="sm"
                    >
                      {t(
                        `state.${["active", "error", "paused"].includes(c.state) ? c.state : "other"}`,
                      )}
                    </Chip>
                    {c.lastPushOn ? (
                      <span className="text-xs text-muted">
                        {t("lastPush", { date: short(c.lastPushOn) })}
                      </span>
                    ) : null}
                  </span>
                </div>
              ))
            )}
            <p className="mt-3 text-xs text-muted">
              <Link href="/sync-health" className={link}>
                {t("syncLink")}
              </Link>
            </p>
          </Card>

          <div className="flex flex-wrap items-center gap-3">
            <SubmitButton testId="save-pricing-settings">{tc("save")}</SubmitButton>
            <LinkButton href={`/calendar?propertyId=${plan.propertyId}`} variant="secondary">
              {t("back")}
            </LinkButton>
            <span className="text-xs text-muted">{t("saveNote")}</span>
          </div>
        </CheckedForm>
      </div>
    </div>
  );
}
