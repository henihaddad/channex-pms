import Link from "@/components/link";
import { cache, type ReactNode } from "react";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { spotText, type CancellationPolicy, type PaymentPlan } from "@pms/core";
import {
  DrizzleBookingEngineRepository,
  DrizzlePaymentPlanRepository,
  DrizzlePricingDefaultsRepository,
  rawRows,
  sql,
} from "@pms/db";
import { cancellationPolicy } from "@pms/jobs";
import { guard } from "@/server/guard";
import { withPermission } from "@/server/with-permission";
import { container } from "@/server/container";
import { ColourField } from "@/components/colour-field";
import type { Charges } from "@/components/fees/types";
import { discountList, feeList, taxList } from "@/components/fees/words";
import {
  Alert,
  AnchorButton,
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
import { planWords, type SayPlan } from "@/lib/payment-words";
import { bpsToPercent, minorToDecimal } from "@/lib/amounts";
import {
  saveEngineSettingsAction,
  saveExtraAction,
  savePromoAction,
  setDirectOnlyAction,
  toggleEngineAction,
} from "./booking-engine.actions";

const loadEngine = withPermission<
  [{ propertyId: string }],
  {
    title: string;
    currency: string;
    settings: Awaited<ReturnType<DrizzleBookingEngineRepository["settings"]>>;
    charges: Charges;
    /** The payment plan that says when guests of this site pay, where one covers it. */
    plan: PaymentPlan | null;
    /** Whoever looks may open the payment plans. */
    plansOpen: boolean;
    cancellation: CancellationPolicy;
    promos: Awaited<ReturnType<DrizzleBookingEngineRepository["listPromos"]>>;
    extras: Awaited<ReturnType<DrizzleBookingEngineRepository["extras"]>>;
    ratePlans: Array<{ id: string; title: string; direct_only: boolean }>;
    appUrl: string;
  } | null
>(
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
    const settings = await repo.settings(propertyId);
    const { fees, discounts } = await new DrizzlePricingDefaultsRepository(ctx.tx).get(propertyId);
    return {
      title: p.title,
      currency: p.currency,
      settings,
      charges: { fees, discounts, taxes: settings.taxes },
      plan: await new DrizzlePaymentPlanRepository(ctx.tx, ctx.orgId).direct(propertyId),
      plansOpen: ctx.can("folio:read"),
      cancellation: await cancellationPolicy(ctx.tx, propertyId),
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
const CANCELLING = ["flexible", "first_night", "non_refundable"] as const;
/** Fields the action can send back as unreadable (`?invalid=`), by the label they carry here. */
const INVALID = [
  "depositAmount",
  "depositPercent",
  "freeUntilDays",
  "lateFeePercent",
  "value",
  "price",
  "colour",
  "spot",
];

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [d, t] = await Promise.all([load(id), getTranslations("engine")]);
  return { title: d ? `${t("title")} · ${d.title}` : t("title") };
}

/** One part of the settings: what it is about beside its fields. */
function Group({
  id,
  title,
  hint,
  children,
}: {
  id?: string;
  title: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <fieldset id={id} className="scroll-mt-24 py-5 first-of-type:pt-0">
      <legend className="float-start mb-3 text-sm font-bold">
        {title}
        {hint ? <span className="block text-xs font-normal text-muted">{hint}</span> : null}
      </legend>
      <div className="clear-both grid gap-4 sm:grid-cols-2">{children}</div>
    </fieldset>
  );
}

/**
 * Per-property booking site (spec 10 §10.3–10.5): on/off, guarantee, theme, promo codes, extras,
 * direct-only plans, embed. Fees, discounts and taxes are shown here and set on their own page.
 */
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
  const [t, tf, tw, tp, locale] = await Promise.all([
    getTranslations("engine"),
    getTranslations("feesPage"),
    getTranslations("fees"),
    getTranslations("paymentPlans"),
    getLocale(),
  ]);
  // a plan with payments decides alone; without one, the guarantee below does (spec 10 §10.4c)
  const plan = d.plan && d.plan.parts.length > 0 ? d.plan : null;
  const s = d.settings;
  const g = s.guarantee;
  const off = d.cancellation;
  const cur = d.currency;
  const bad = invalid && INVALID.includes(invalid) ? invalid : null;
  const err = (field: string) => (bad === field ? t("invalidAmount") : undefined);
  const upTo = (field: string, most: number) =>
    bad === field ? t("invalidWhole", { most }) : undefined;
  return (
    <div className="space-y-6">
      <PageHeader
        title={
          <>
            {t("title")} · <bdi>{d.title}</bdi>
          </>
        }
        description={
          <Chip
            size="sm"
            color={s.enabled ? "success" : "default"}
            data-testid="engine-state"
            data-enabled={s.enabled ? "1" : "0"}
          >
            {s.enabled ? t("enabled") : t("disabled")}
          </Chip>
        }
        actions={
          <>
            {s.enabled ? (
              <AnchorButton
                href={`/book/${id}`}
                variant="secondary"
                size="sm"
                target="_blank"
                data-testid="open-storefront"
              >
                {t("openStorefront")}
              </AnchorButton>
            ) : null}
            <form action={toggleEngineAction}>
              <input type="hidden" name="propertyId" value={id} />
              <input type="hidden" name="enabled" value={s.enabled ? "0" : "1"} />
              <SubmitButton
                variant={s.enabled ? "ghost" : "primary"}
                testId="toggle-engine"
                size="sm"
              >
                {s.enabled ? t("toggleOff") : t("toggleOn")}
              </SubmitButton>
            </form>
          </>
        }
      />
      {bad ? (
        <Alert tone="error" live={false}>
          {t("invalidBanner")}
        </Alert>
      ) : null}
      <Card
        title={t("prices")}
        description={t("pricesHint")}
        actions={
          <>
            <LinkButton href={`/calendar/fees?propertyId=${id}`} size="sm" data-testid="open-fees">
              {t("changeFees")}
            </LinkButton>
          </>
        }
      >
        <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-3" data-testid="engine-prices">
          {[
            { key: "fees", items: feeList(d.charges.fees, cur, tw, locale) },
            { key: "discounts", items: discountList(d.charges.discounts, tf, locale) },
            { key: "taxes", items: taxList(d.charges.taxes, cur, tf, locale) },
          ].map((x) => (
            <div key={x.key}>
              <dt className="text-xs font-semibold text-muted">{tf(x.key)}</dt>
              {(x.items.length > 0 ? x.items : [t("none")]).map((line) => (
                <dd key={line} className={x.items.length > 0 ? "mt-0.5" : "mt-0.5 text-muted"}>
                  {line}
                </dd>
              ))}
            </div>
          ))}
        </dl>
      </Card>
      <Card title={t("settings")}>
        <form action={saveEngineSettingsAction} className="group/engine divide-y divide-border">
          <input type="hidden" name="propertyId" value={id} />
          <Group title={t("group.payment")}>
            {plan ? (
              <div className="flex flex-col gap-1 text-sm sm:col-span-2" data-testid="site-plan">
                <p className="font-semibold first-letter:uppercase">
                  {planWords(plan, tp as unknown as SayPlan, cur, locale)}
                </p>
                <p className="text-muted">
                  {tp("inForce.body")}{" "}
                  {d.plansOpen ? (
                    <Link
                      href={`/financials/payment-plans/${plan.id}`}
                      className="font-semibold text-accent underline"
                    >
                      {tp("inForce.open")}
                    </Link>
                  ) : null}
                </p>
              </div>
            ) : (
              <>
                <Select label={t("guarantee")} name="guarantee" defaultValue={g.kind}>
                  {GUARANTEES.map((k) => (
                    <option key={k} value={k}>
                      {t(`guarantees.${k}`)}
                    </option>
                  ))}
                </Select>
                {/* the amount of a deposit shows only while a deposit is what is chosen */}
                <div className="hidden group-has-[option[value=deposit_fixed]:checked]/engine:block">
                  <Field
                    label={t("depositAmount", { currency: cur })}
                    name="depositAmount"
                    inputMode="decimal"
                    required={false}
                    defaultValue={
                      g.kind === "deposit_fixed" ? minorToDecimal(g.amountMinor, cur) : ""
                    }
                    error={err("depositAmount")}
                  />
                </div>
                <div className="hidden group-has-[option[value=deposit_percent]:checked]/engine:block">
                  <Field
                    label={t("depositPercent")}
                    name="depositPercent"
                    inputMode="decimal"
                    required={false}
                    defaultValue={g.kind === "deposit_percent" ? bpsToPercent(g.percentBps) : ""}
                    error={err("depositPercent")}
                  />
                </div>
                {d.plansOpen ? (
                  <p className="text-xs text-muted sm:col-span-2">
                    {tp("inForce.none")}{" "}
                    <Link
                      href="/financials/payment-plans"
                      className="font-semibold text-accent underline"
                    >
                      {tp("inForce.link")}
                    </Link>
                  </p>
                ) : null}
              </>
            )}
          </Group>
          <Group id="cancelling" title={t("group.cancelling")} hint={t("cancelHint")}>
            <Select label={t("cancelKind")} name="cancelling" defaultValue={off.type}>
              {CANCELLING.map((k) => (
                <option key={k} value={k}>
                  {t(`cancelKinds.${k}`)}
                </option>
              ))}
            </Select>
            <div className="hidden gap-4 group-has-[option[value=flexible]:checked]/engine:grid sm:grid-cols-2">
              <Field
                label={t("freeUntilDays")}
                name="freeUntilDays"
                type="number"
                min={0}
                max={365}
                required={false}
                defaultValue={String(off.type === "flexible" ? off.freeUntilDaysBefore : 3)}
                error={upTo("freeUntilDays", 365)}
              />
              <Field
                label={t("lateFeePercent")}
                name="lateFeePercent"
                type="number"
                min={0}
                max={100}
                required={false}
                defaultValue={String(off.type === "flexible" ? off.lateFeePercent : 100)}
                error={upTo("lateFeePercent", 100)}
              />
            </div>
          </Group>
          <Group title={t("group.look")}>
            <TextareaField
              className="sm:col-span-2"
              label={t("description")}
              name="description"
              rows={3}
              defaultValue={s.description ?? ""}
              description={t("descriptionHint")}
            />
            <Field
              label={t("attributes")}
              name="attributes"
              required={false}
              defaultValue={s.attributes.join(", ")}
              description={t("attributesHint")}
            />
            <ColourField
              label={t("themeColour")}
              hint={t("themeColourHint")}
              name="colour"
              defaultValue={s.theme.colour ?? ""}
              error={bad === "colour" ? t("invalidColour") : undefined}
              words={{ pick: t("pickColour"), example: t("colourExample") }}
            />
          </Group>
          <Group title={t("group.guests")}>
            <Field
              className="sm:col-span-2"
              label={t("spot")}
              name="spot"
              required={false}
              dir="ltr"
              placeholder="38.71263, -9.12931"
              defaultValue={
                s.lat !== null && s.lng !== null ? spotText({ lat: s.lat, lng: s.lng }) : ""
              }
              description={t("spotHint")}
              error={bad === "spot" ? t("invalidSpot") : undefined}
            />
            <Field
              label={t("accessReveal")}
              name="accessRevealHours"
              type="number"
              min={0}
              required={false}
              defaultValue={String(s.accessRevealHours)}
            />
            <TextareaField
              className="sm:col-span-2"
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
              className="sm:col-span-2"
            >
              {t("abandonment")}
            </Checkbox>
          </Group>
          <div className="pt-5">
            <SubmitButton testId="save-engine-settings" pendingLabel={t("saving")}>
              {t("save")}
            </SubmitButton>
          </div>
        </form>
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
        </Card>
        <Card title={t("extras")}>
          <ul className="mb-3 space-y-1 text-sm" data-testid="extra-list">
            {d.extras.map((e) => (
              <li key={e.id} data-testid="extra-row">
                {e.name} · {money(e.priceMinor, cur, locale)} /{" "}
                {e.per === "night"
                  ? t("perNight")
                  : e.per === "person"
                    ? t("perPerson")
                    : t("perStay")}
              </li>
            ))}
          </ul>
          <form action={saveExtraAction} className="grid gap-2 sm:grid-cols-3">
            <input type="hidden" name="propertyId" value={id} />
            <Field label={t("extraName")} name="name" />
            <Field
              label={t("price", { currency: cur })}
              name="price"
              inputMode="decimal"
              error={err("price")}
            />
            <div>
              <Select label={t("per")} name="per" defaultValue="stay">
                <option value="stay">{t("perStay")}</option>
                <option value="night">{t("perNight")}</option>
                <option value="person">{t("perPerson")}</option>
              </Select>
            </div>
            <div>
              <SubmitButton testId="add-extra" pendingLabel={t("adding")}>
                {t("addExtra")}
              </SubmitButton>
            </div>
          </form>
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
