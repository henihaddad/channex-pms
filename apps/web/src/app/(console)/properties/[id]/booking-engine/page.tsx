import { May, ReadOnly } from "@/components/doors";
import Link from "@/components/link";
import { cache } from "react";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { DrizzleBookingEngineRepository, rawRows, sql } from "@pms/db";
import { guard } from "@/server/guard";
import { withPermission } from "@/server/with-permission";
import { container } from "@/server/container";
import {
  Alert,
  Card,
  Checkbox,
  Chip,
  Field,
  Input,
  LinkButton,
  PageHeader,
  Select,
  SubmitButton,
  TextareaField,
} from "@/components/ui";
import { money, percent } from "@/lib/format";
import { bpsToPercent, minorToDecimal } from "@/lib/amounts";
import {
  saveEngineSettingsAction,
  saveExtraAction,
  savePromoAction,
  setDirectOnlyAction,
  toggleEngineAction,
} from "./booking-engine.actions";

interface Engine {
  title: string;
  currency: string;
  settings: Awaited<ReturnType<DrizzleBookingEngineRepository["settings"]>>;
  promos: Awaited<ReturnType<DrizzleBookingEngineRepository["listPromos"]>>;
  extras: Awaited<ReturnType<DrizzleBookingEngineRepository["extras"]>>;
  ratePlans: Array<{ id: string; title: string; direct_only: boolean }>;
  appUrl: string;
}
const loadEngine = withPermission<[{ propertyId: string }], Engine | null>(
  "channel:read",
  {
    scope: "property",
    resolveScope: (i) => ({ kind: "property", id: i.propertyId }),
    audit: false,
  },
  async (ctx, { propertyId }) => {
    const c = await container();
    const [p] = await rawRows<{ title: string; currency: string }>(
      ctx.tx,
      sql`select title, currency from property where id = ${propertyId} and archived_at is null`,
    );
    if (!p) return null;
    const repo = new DrizzleBookingEngineRepository(ctx.tx, ctx.orgId, c.crypto);
    return {
      title: p.title,
      currency: p.currency,
      settings: await repo.settings(propertyId),
      promos: (await repo.listPromos()).filter((x) => !x.propertyId || x.propertyId === propertyId),
      extras: await repo.extras(propertyId),
      ratePlans: await rawRows<{ id: string; title: string; direct_only: boolean }>(
        ctx.tx,
        sql`select id, title, direct_only from rate_plan where property_id = ${propertyId} and archived_at is null order by title`,
      ),
      appUrl: c.config.NEXT_PUBLIC_APP_URL,
    };
  },
);

/** One load per request, shared by the title and the page. */
const load = cache((propertyId: string) => guard(() => loadEngine({ propertyId })));

const GUARANTEES = [
  "pay_at_property",
  "card_on_file",
  "deposit_fixed",
  "deposit_percent",
  "prepay",
] as const;
/** Fields the action can send back as unreadable (`?invalid=`), by the label they carry here. */
const INVALID = ["depositAmount", "depositPercent", "vatPercent", "cityTax", "value", "price"];

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [d, t] = await Promise.all([load(id), getTranslations("engine")]);
  return { title: d ? `${t("title")} · ${d.title}` : t("title") };
}

/** Per-property booking site (spec 10 §10.3–10.5): on/off, guarantee, taxes, theme, promo codes, extras, direct-only plans, embed. */
export default async function BookingEnginePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ invalid?: string }>;
}) {
  const { id } = await params;
  const { invalid } = await searchParams;
  const d = await load(id);
  if (!d) notFound();
  const [t, tp, locale] = await Promise.all([
    getTranslations("engine"),
    getTranslations("properties"),
    getLocale(),
  ]);
  const s = d.settings;
  const g = s.guarantee;
  const cur = d.currency;
  const bad = invalid && INVALID.includes(invalid) ? invalid : null;
  const err = (field: string) => (bad === field ? t("invalidAmount") : undefined);
  const per = (p: "stay" | "night" | "person") =>
    t(p === "night" ? "perNight" : p === "person" ? "perPerson" : "perStay");
  return (
    <div className="space-y-6">
      <PageHeader
        crumb={[
          { href: "/properties", label: tp("title") },
          { href: `/properties/${id}`, label: d.title },
          { label: t("title") },
        ]}
        title={t("title")}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Chip
              color={s.enabled ? "success" : "default"}
              data-testid="engine-state"
              data-enabled={s.enabled ? "1" : "0"}
            >
              {s.enabled ? t("enabled") : t("disabled")}
            </Chip>
            <May do="channel:activate">
              <form action={toggleEngineAction}>
                <input type="hidden" name="propertyId" value={id} />
                <input type="hidden" name="enabled" value={s.enabled ? "0" : "1"} />
                <SubmitButton variant="secondary" testId="toggle-engine">
                  {s.enabled ? t("toggleOff") : t("toggleOn")}
                </SubmitButton>
              </form>
            </May>
            {s.enabled ? (
              <LinkButton
                href={`/book/${id}`}
                variant="primary"
                target="_blank"
                data-testid="open-storefront"
              >
                {t("openStorefront")}
              </LinkButton>
            ) : null}
          </div>
        }
      />
      {bad ? (
        <Alert tone="error" live={false}>
          {t("invalidBanner")}
        </Alert>
      ) : null}
      <Card title={t("settings")}>
        <ReadOnly unless="channel:update_settings">
          <form action={saveEngineSettingsAction} className="grid gap-3 sm:grid-cols-3">
            <input type="hidden" name="propertyId" value={id} />
            <div>
              <Select label={t("guarantee")} name="guarantee" defaultValue={g.kind}>
                {GUARANTEES.map((k) => (
                  <option key={k} value={k}>
                    {t(`guarantees.${k}`)}
                  </option>
                ))}
              </Select>
            </div>
            <Field
              label={t("depositAmount", { currency: cur })}
              name="depositAmount"
              inputMode="decimal"
              required={false}
              defaultValue={g.kind === "deposit_fixed" ? minorToDecimal(g.amountMinor, cur) : ""}
              description={t("depositAmountHint")}
              error={err("depositAmount")}
            />
            <Field
              label={t("depositPercent")}
              name="depositPercent"
              inputMode="decimal"
              required={false}
              defaultValue={g.kind === "deposit_percent" ? bpsToPercent(g.percentBps) : ""}
              description={t("depositPercentHint")}
              error={err("depositPercent")}
            />
            <Field
              label={t("vatBps")}
              name="vatPercent"
              inputMode="decimal"
              required={false}
              defaultValue={bpsToPercent(s.taxes.vatBps)}
              error={err("vatPercent")}
            />
            <Field
              label={t("cityTax", { currency: cur })}
              name="cityTax"
              inputMode="decimal"
              required={false}
              defaultValue={minorToDecimal(s.taxes.cityTaxPerPersonNightMinor, cur)}
              error={err("cityTax")}
            />
            <Field
              label={t("cityTaxMax")}
              name="cityTaxMax"
              type="number"
              min={0}
              required={false}
              defaultValue={
                s.taxes.cityTaxMaxNights === null ? "" : String(s.taxes.cityTaxMaxNights)
              }
            />
            <Field
              label={t("accessReveal")}
              name="accessRevealHours"
              type="number"
              min={0}
              required={false}
              defaultValue={String(s.accessRevealHours)}
            />
            <Field
              label={t("lat")}
              name="lat"
              inputMode="decimal"
              required={false}
              defaultValue={s.lat ?? ""}
            />
            <Field
              label={t("lng")}
              name="lng"
              inputMode="decimal"
              required={false}
              defaultValue={s.lng ?? ""}
            />
            <Field
              label={t("themeColour")}
              name="colour"
              required={false}
              defaultValue={s.theme.colour ?? ""}
              placeholder="#0f766e"
              spellCheck={false}
            />
            <div className="sm:col-span-2">
              <Field
                label={t("attributes")}
                name="attributes"
                required={false}
                defaultValue={s.attributes.join(", ")}
              />
            </div>
            <TextareaField
              className="sm:col-span-3"
              label={t("description")}
              name="description"
              rows={2}
              defaultValue={s.description ?? ""}
            />
            <TextareaField
              className="sm:col-span-3"
              label={t("houseManual")}
              name="houseManual"
              rows={3}
              defaultValue={s.houseManual ?? ""}
              description={
                <>
                  {t("houseManualHint")}{" "}
                  <Link
                    href={`/properties/${id}/guide?section=arrival`}
                    className="font-semibold text-accent hover:underline"
                  >
                    {t("openGuide")}
                  </Link>
                </>
              }
            />
            <Checkbox
              name="abandonment"
              defaultChecked={s.abandonmentEmails}
              className="sm:col-span-3"
            >
              {t("abandonment")}
            </Checkbox>
            <div>
              <SubmitButton testId="save-engine-settings" pendingLabel={t("saving")}>
                {t("save")}
              </SubmitButton>
            </div>
          </form>
        </ReadOnly>
      </Card>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title={t("promoCodes")}>
          <ul className="mb-3 space-y-1 text-sm" data-testid="promo-list">
            {d.promos.map((p) => (
              <li key={p.id} data-testid="promo-row">
                <code>{p.code}</code> ·{" "}
                {p.kind === "percent"
                  ? percent(p.value, { ratio: false, locale })
                  : money(p.value, cur, locale)}{" "}
                · {t("usesCount", { n: p.uses })}
                {p.singleUse ? ` · ${t("singleUse")}` : ""}
              </li>
            ))}
          </ul>
          <May do="rate_plan:update">
            <form action={savePromoAction} className="grid gap-2 sm:grid-cols-3">
              <input type="hidden" name="propertyId" value={id} />
              <Field label={t("code")} name="code" spellCheck={false} />
              <div>
                <Select label={t("kind")} name="kind" defaultValue="percent">
                  <option value="percent">{t("percent")}</option>
                  <option value="amount">{t("amountIn", { currency: cur })}</option>
                </Select>
              </div>
              <Field
                label={t("value")}
                name="value"
                inputMode="decimal"
                description={t("valueHint", { currency: cur })}
                error={err("value")}
              />
              <Field label={t("validFrom")} name="validFrom" type="date" required={false} />
              <Field label={t("validTo")} name="validTo" type="date" required={false} />
              <Field label={t("maxUses")} name="maxUses" type="number" min={1} required={false} />
              <Checkbox name="singleUse">{t("singleUse")}</Checkbox>
              <div>
                <SubmitButton testId="add-promo" pendingLabel={t("adding")}>
                  {t("addPromo")}
                </SubmitButton>
              </div>
            </form>
          </May>
        </Card>
        <Card title={t("extras")} id="extras" className="scroll-mt-24">
          <ul className="mb-4 divide-y divide-border text-sm" data-testid="extra-list">
            {d.extras.map((e) => {
              const line = (
                <>
                  <span className={e.active ? "font-semibold" : "text-muted"}>
                    <bdi>{e.name}</bdi>
                  </span>
                  <span className="text-muted tabular-nums">
                    {money(e.priceMinor, cur, locale)} / {per(e.per)}
                  </span>
                  {!e.active ? (
                    <Chip size="sm">{t("extraOff")}</Chip>
                  ) : e.needsConfirmation ? (
                    <Chip size="sm" color="accent">
                      {t("extraAsk")}
                    </Chip>
                  ) : null}
                </>
              );
              return (
                <li key={e.id} data-testid="extra-row" data-active={e.active ? "1" : "0"}>
                  <May
                    do="rate_plan:update"
                    otherwise={
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5">
                        {line}
                        {e.description ? (
                          <bdi className="basis-full text-xs text-muted">{e.description}</bdi>
                        ) : null}
                      </div>
                    }
                  >
                    <details className="group">
                      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 py-2.5 [&::-webkit-details-marker]:hidden">
                        {line}
                        <span className="ms-auto text-xs font-semibold text-accent group-open:hidden">
                          {t("extraEdit")}
                        </span>
                      </summary>
                      <ExtraForm propertyId={id} currency={cur} extra={e} />
                    </details>
                  </May>
                </li>
              );
            })}
          </ul>
          <May do="rate_plan:update">
            <ExtraForm propertyId={id} currency={cur} error={err("price")} />
          </May>
        </Card>
      </div>
      <Card title={t("ratePlans")}>
        <ul className="space-y-1 text-sm" data-testid="rate-plan-list">
          {d.ratePlans.map((rp) => (
            <li
              key={rp.id}
              className="flex items-center justify-between gap-3"
              data-direct-only={rp.direct_only ? "1" : "0"}
            >
              <span>
                {rp.title} · {rp.direct_only ? t("directOnly") : t("everywhere")}
              </span>
              <May do="rate_plan:update">
                <form action={setDirectOnlyAction}>
                  <input type="hidden" name="propertyId" value={id} />
                  <input type="hidden" name="ratePlanId" value={rp.id} />
                  <input type="hidden" name="directOnly" value={rp.direct_only ? "0" : "1"} />
                  <SubmitButton
                    variant="secondary"
                    testId="toggle-direct-only"
                    size="sm"
                    aria-label={`${rp.direct_only ? t("makeShared") : t("makeDirectOnly")}: ${rp.title}`}
                  >
                    {rp.direct_only ? t("makeShared") : t("makeDirectOnly")}
                  </SubmitButton>
                </form>
              </May>
            </li>
          ))}
        </ul>
      </Card>
      <Card title={t("embedTitle")}>
        <p className="mb-2 text-xs text-muted">{t("embedHint")}</p>
        <pre
          className="overflow-x-auto rounded bg-foreground p-3 text-xs text-background"
          data-testid="embed-snippet"
        >
          {`<div id="book"></div>\n<script src="${d.appUrl}/widget.js" data-property="${id}" data-target="#book"></script>`}
        </pre>
        <p className="mt-2 text-xs text-muted">
          <Input readOnly value={`${d.appUrl}/book/${id}`} aria-label={t("bookingSiteUrl")} />
        </p>
      </Card>
    </div>
  );
}

/** One extra: the same fields to add it and to change it later. */
async function ExtraForm({
  propertyId,
  currency,
  extra,
  error,
}: {
  propertyId: string;
  currency: string;
  extra?: Engine["extras"][number];
  error?: string | undefined;
}) {
  const t = await getTranslations("engine");
  // several of these forms stand on one page, so each names its own fields
  const at = (field: string) => `extra-${extra?.id ?? "new"}-${field}`;
  return (
    <form
      action={saveExtraAction}
      className="grid items-start gap-3 pb-4 sm:grid-cols-3"
      data-testid={extra ? "edit-extra" : "new-extra"}
    >
      <input type="hidden" name="propertyId" value={propertyId} />
      {extra ? <input type="hidden" name="id" value={extra.id} /> : null}
      <Field id={at("name")} label={t("extraName")} name="name" defaultValue={extra?.name} />
      <Field
        id={at("price")}
        label={t("price", { currency })}
        name="price"
        inputMode="decimal"
        defaultValue={extra ? minorToDecimal(extra.priceMinor, currency) : undefined}
        error={error}
      />
      <Select id={at("per")} label={t("per")} name="per" defaultValue={extra?.per ?? "stay"}>
        <option value="stay">{t("perStay")}</option>
        <option value="night">{t("perNight")}</option>
        <option value="person">{t("perPerson")}</option>
      </Select>
      <Field
        id={at("text")}
        label={t("extraText")}
        name="description"
        required={false}
        description={t("extraTextHint")}
        defaultValue={extra?.description ?? undefined}
        className="sm:col-span-2"
      />
      <Select
        id={at("how")}
        label={t("extraHow")}
        description={t("extraHowHint")}
        name="how"
        defaultValue={!extra || extra.active ? (extra?.needsConfirmation ? "ask" : "now") : "off"}
      >
        <option value="now">{t("extraNow")}</option>
        <option value="ask">{t("extraAsk")}</option>
        {extra ? <option value="off">{t("extraOff")}</option> : null}
      </Select>
      <div>
        <SubmitButton
          testId={extra ? "save-extra" : "add-extra"}
          pendingLabel={t("adding")}
          variant={extra ? "secondary" : "primary"}
        >
          {t(extra ? "extraSave" : "addExtra")}
        </SubmitButton>
      </div>
    </form>
  );
}
