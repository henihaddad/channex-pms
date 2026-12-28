import { ReadOnly } from "@/components/doors";
import Link from "@/components/link";
import { cache, type ReactNode } from "react";
import { getLocale, getTranslations } from "next-intl/server";
import { PROVISION_STEPS } from "@pms/core";
import {
  Alert,
  Button,
  Card,
  Chip,
  DataTable,
  Field,
  Input,
  LinkButton,
  PageHeader,
  Select,
  Stat,
  SubmitButton,
  cn,
} from "@/components/ui";
import { Dots } from "@/components/dots";
import { guard } from "@/server/guard";
import { myButtons, myRights } from "@/server/my-rights";
import { opens } from "@/lib/console-map";
import { channelLabel, dateThere, day, elapsed, money, percent } from "@/lib/format";
import { countryOptions } from "@/lib/iso";
import {
  addDerivedPlanAction,
  addPolicyAction,
  forceResyncAction,
  loadProperty,
  loadPropertyOverview,
  updateDetailsAction,
  updateRoomTypeCountAction,
  type PropertyOverview,
} from "./property.actions";
import { AutoRefresh } from "../../auto-refresh";
import { ChannelDot, channelName } from "../channel-dot";
import { derivedLabel } from "../derived-label";

const stateColor: Record<string, "success" | "accent" | "default" | "warning"> = {
  live: "success",
  syncing: "accent",
  draft: "default",
  suspended: "warning",
};

type T = Awaited<ReturnType<typeof getTranslations<"properties">>>;

/** One load per request, shared by the title and the page. */
const load = cache((id: string) => guard(() => loadProperty(id)));

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const d = await load(id);
  return { title: d.property.title };
}

/**
 * One property (design "Property"): the photos and four numbers that say how it is doing,
 * its rooms and rate plans, and its details on the left; on the right what is still missing
 * from its content, where it sells, who owns it and who cleans it. Setup steps and provider
 * ids sit behind "Technical details".
 */
export default async function PropertyPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [t, ts, locale] = await Promise.all([
    getTranslations("properties"),
    getTranslations("syncHealth"),
    getLocale(),
  ]);
  const [d, o, rights, can] = await Promise.all([
    load(id),
    guard(() => loadPropertyOverview(id)),
    myRights(),
    myButtons(),
  ]);
  const leads = (href: string) => opens(rights, href);
  const mayEdit = can(updateDetailsAction);
  const stepIndex = d.provisioning ? PROVISION_STEPS.indexOf(d.provisioning.step) : -1;
  const state = d.property.state;
  const policy = d.policies[0];
  const settingUp = state === "syncing" || state === "draft";
  // the booking site has a line of its own
  const channels = d.connections.filter((c) => c.adapterCode !== "direct");
  return (
    <div className="space-y-5">
      <PageHeader
        crumb={[{ href: "/properties", label: t("title") }, { label: d.property.title }]}
        title={
          <span className="flex flex-wrap items-center gap-3">
            {d.property.title}
            <Chip
              color={stateColor[state] ?? "default"}
              data-testid="property-state"
              data-state={state}
            >
              {t(`states.${state}`)}
            </Chip>
          </span>
        }
        actions={
          <>
            {leads("/calendar") ? (
              <LinkButton href={`/calendar?propertyId=${d.property.id}`} variant="secondary">
                {t("openCalendar")}
              </LinkButton>
            ) : null}
            {o.vitals.directEnabled ? (
              <LinkButton href={`/book/${d.property.id}`} variant="primary" target="_blank">
                {t("detail.viewBookingPage")}
              </LinkButton>
            ) : !rights.may("channel:activate") ? null : (
              <LinkButton href={`/properties/${d.property.id}/booking-engine`} variant="primary">
                {t("detail.setUpBookingPage")}
              </LinkButton>
            )}
          </>
        }
      />

      {state === "live" && channels.length === 0 && leads("/channels") ? (
        <Alert tone="success" title={t("whatsNext")}>
          {t("nextLive")}{" "}
          <Link href="/channels" className="font-medium underline">
            {t("nextLiveAction")}
          </Link>
        </Alert>
      ) : null}
      {/* re-renders while setup runs, and stops once the property is live */}
      <AutoRefresh active={settingUp} />
      {settingUp ? (
        <Alert tone="info" title={t("whatsNext")} data-testid="setup-progress">
          <p>{state === "syncing" ? t("nextSyncing") : t("nextDraft")}</p>
          {d.provisioning?.lastError ? (
            <p className="mt-2 text-danger">
              {t("detail.setupStopped", { n: d.provisioning.attempts })}{" "}
              <span className="text-xs break-words">{d.provisioning.lastError}</span>
            </p>
          ) : null}
          {can(forceResyncAction) ? (
            <form action={forceResyncAction} className="mt-3">
              <input type="hidden" name="propertyId" value={d.property.id} />
              <SubmitButton variant="secondary" size="sm" pendingLabel={t("retrying")}>
                {t("retry")}
              </SubmitButton>
            </form>
          ) : null}
        </Alert>
      ) : null}

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="flex min-w-0 flex-col gap-5">
          <Card id="photos" className="scroll-mt-24">
            <PhotoMosaic
              photos={o.extras.photos}
              t={t}
              more={leads("/properties/import") ? "/properties/import" : null}
            />
            {/* who comes next is only for whoever may read a booking: the others share the row */}
            <div className="mt-4 grid grid-cols-2 gap-3 xl:auto-cols-fr xl:grid-flow-col xl:grid-cols-none">
              <Kpis o={o} currency={d.property.currency} t={t} locale={locale} />
            </div>
          </Card>

          <RoomsAndPlans d={d} o={o} t={t} locale={locale} can={can} />

          <Card
            id="rules"
            title={t("detail.rulesTitle")}
            description={t("detail.rulesHint")}
            className="scroll-mt-24"
          >
            {d.policies.length === 0 ? (
              <p className="text-sm text-muted">{t("detail.noPolicies")}</p>
            ) : (
              <ul className="divide-y divide-border text-sm">
                {d.policies.map((p) => (
                  <li key={p.id} className="flex justify-between gap-3 py-2">
                    <span className="font-semibold">{p.title}</span>
                    <span className="text-muted">
                      {t("checkIn")} {p.checkInTime} · {t("checkOut")} {p.checkOutTime}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {rights.may("property:publish_content") ? (
              <p className="mt-3 text-sm">
                <Link
                  href={`/properties/${d.property.id}/guide?section=house_rules`}
                  className="font-semibold text-accent hover:underline"
                >
                  {o.guide?.houseRules ? t("detail.editHouseRules") : t("detail.writeHouseRules")}
                </Link>
              </p>
            ) : null}
            {can(addPolicyAction) ? (
              <details className="mt-3 rounded-xl border border-border p-4">
                <summary className="cursor-pointer text-sm font-medium">{t("policyTitle")}</summary>
                <form action={addPolicyAction} className="mt-3 grid items-end gap-2 sm:grid-cols-4">
                  <input type="hidden" name="propertyId" value={d.property.id} />
                  <Field
                    label={t("policyName")}
                    name="title"
                    placeholder={t("policyPlaceholder")}
                  />
                  <Field label={t("checkIn")} name="checkInTime" defaultValue="15:00" />
                  <Field label={t("checkOut")} name="checkOutTime" defaultValue="11:00" />
                  <SubmitButton variant="secondary" pendingLabel={t("adding")}>
                    {t("addPolicy")}
                  </SubmitButton>
                </form>
              </details>
            ) : null}
          </Card>

          <Card id="settings" title={t("detail.details")} className="scroll-mt-24">
            {/* whoever may only look reads the same fields, and has nothing to save */}
            <ReadOnly unless="property:update">
              <form
                action={updateDetailsAction}
                className="grid gap-3 sm:grid-cols-2"
                data-testid="details-form"
              >
                <input type="hidden" name="propertyId" value={d.property.id} />
                <Field label={t("detail.name")} name="title" defaultValue={d.property.title} />
                <Select
                  label={t("detail.propertyType")}
                  name="kindShown"
                  defaultValue={d.property.kind}
                  disabled
                  description={t("detail.propertyTypeHint")}
                >
                  {(["single_unit", "multi_unit", "hotel"] as const).map((k) => (
                    <option key={k} value={k}>
                      {t(`kinds.${k}`)}
                    </option>
                  ))}
                </Select>
                <Field
                  label={t("wizard.street")}
                  name="street"
                  required={false}
                  defaultValue={d.property.address.street ?? ""}
                />
                <div className="grid grid-cols-[1fr_2fr] gap-3">
                  <Field
                    label={t("wizard.postcode")}
                    name="postcode"
                    required={false}
                    defaultValue={d.property.address.postcode ?? ""}
                  />
                  <Field
                    label={t("wizard.city")}
                    name="city"
                    required={false}
                    defaultValue={d.property.address.city ?? ""}
                  />
                </div>
                {/* whose guests an authority hears of goes by the country (spec 10 §10.6a) */}
                <Select
                  label={t("wizard.country")}
                  name="country"
                  defaultValue={d.property.address.country?.toUpperCase() ?? ""}
                  className="sm:col-span-2"
                >
                  {d.property.address.country ? null : (
                    <option value="">{t("detail.noCountry")}</option>
                  )}
                  {countryOptions(locale).map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </Select>
                <Field
                  label={t("detail.checkInFrom")}
                  name="checkInTime"
                  type="time"
                  defaultValue={policy?.checkInTime ?? "15:00"}
                />
                <Field
                  label={t("detail.checkOutBy")}
                  name="checkOutTime"
                  type="time"
                  defaultValue={policy?.checkOutTime ?? "11:00"}
                />
                <p className="text-xs text-muted sm:col-span-2">
                  {t("detail.timezoneLine", { tz: d.property.timezone.replace(/_/g, " ") })}
                </p>
                {mayEdit ? (
                  <div className="flex gap-2 sm:col-span-2">
                    <SubmitButton pendingLabel={t("saving")}>{t("detail.save")}</SubmitButton>
                    <Button type="reset" variant="secondary">
                      {t("detail.discard")}
                    </Button>
                  </div>
                ) : null}
              </form>
            </ReadOnly>
          </Card>

          <details
            className="rounded-card border border-border bg-surface px-5 py-4 text-sm"
            data-testid="technical-details"
          >
            <summary className="cursor-pointer font-medium">{t("technical")}</summary>
            <dl className="mt-3 grid gap-x-6 gap-y-1 text-xs sm:grid-cols-[auto_1fr]">
              <dt className="text-muted">{t("setupStep")}</dt>
              <dd>
                <ol className="flex flex-wrap gap-1.5" data-testid="provisioning-steps">
                  {PROVISION_STEPS.map((s, i) => (
                    <li
                      key={s}
                      className={`rounded px-2 py-0.5 ${i < stepIndex || d.provisioning?.step === "live" ? "bg-success-soft text-success-soft-foreground" : i === stepIndex ? "bg-accent-soft text-accent" : "bg-background text-muted"}`}
                    >
                      {s}
                    </li>
                  ))}
                </ol>
              </dd>
              <dt className="text-muted">{t("channexId")}</dt>
              <dd className="font-mono">{d.property.channexPropertyId ?? "—"}</dd>
              {d.property.expectedRemovalDate ? (
                <>
                  <dt className="text-danger">{t("removalDate")}</dt>
                  <dd className="text-danger" data-testid="removal-scheduled">
                    {day(d.property.expectedRemovalDate, locale)}
                  </dd>
                </>
              ) : null}
              <dt className="text-muted">{t("webhook")}</dt>
              <dd>{d.property.webhookToken ? t("registered") : "—"}</dd>
              <dt className="text-muted">{t("cells")}</dt>
              <dd>
                {Object.entries(d.health)
                  .map(([k, v]) => `${CELL_STATES.includes(k) ? ts(`states.${k}`) : k} ${v}`)
                  .join(", ") || "—"}
              </dd>
            </dl>
            {state === "live" && can(forceResyncAction) ? (
              <form action={forceResyncAction} className="mt-3">
                <input type="hidden" name="propertyId" value={d.property.id} />
                <SubmitButton variant="ghost" size="sm" pendingLabel={t("retrying")}>
                  {t("forceResync")}
                </SubmitButton>
              </form>
            ) : null}
            {d.bulkOps.length > 0 ? (
              <div className="mt-3">
                <p className="text-xs text-muted">{t("recentOpsHint")}</p>
                <ul className="text-xs text-muted">
                  {d.bulkOps.map((op) => (
                    <li key={op.id}>
                      {day(dateThere(op.createdAt, d.property.timezone), locale)} ·{" "}
                      {t("detail.bulkCells", { count: op.cellCount })}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </details>
        </div>

        <div className="flex min-w-0 flex-col gap-5">
          <Card title={t("detail.content")} data-testid="content-status">
            <ul className="flex flex-col gap-2.5 text-sm">
              <StatusRow
                href={`/properties/${d.property.id}/guide`}
                label={t("guestGuide")}
                chip={
                  !o.guide || o.guide.written === 0 ? (
                    <Chip color="warning">{t("detail.notStarted")}</Chip>
                  ) : (
                    <Chip color={o.guide.published ? "success" : "default"}>
                      {t(o.guide.published ? "detail.guidePublished" : "detail.guideDraft", {
                        written: o.guide.written,
                        total: o.guide.total,
                      })}
                    </Chip>
                  )
                }
              />
              <StatusRow
                href={`/properties/${d.property.id}/guide?section=house_rules`}
                label={t("content.houseRules")}
                chip={
                  o.guide?.houseRules ? (
                    <Chip color="success">{t("detail.complete")}</Chip>
                  ) : (
                    <Chip color="warning">{t("detail.missing")}</Chip>
                  )
                }
              />
              <StatusRow
                href="#photos"
                label={t("content.photos")}
                chip={<Chip>{o.extras.photos.length}</Chip>}
              />
              {o.smart && leads("/calendar/smart-pricing") ? (
                <StatusRow
                  href={`/calendar/smart-pricing/${o.smart.ratePlanId}`}
                  label={t("detail.smartPricing")}
                  chip={
                    <Chip color={o.smart.mode === "off" ? "default" : "success"}>
                      {t(`detail.smart.${o.smart.mode}`)}
                    </Chip>
                  }
                />
              ) : null}
              {leads(`/properties/${d.property.id}/pricing`) ? (
                <StatusRow
                  href={`/properties/${d.property.id}/pricing`}
                  label={t("pricingImport")}
                  chip={
                    o.pricing.enabled ? (
                      <Chip color="accent">
                        {t("detail.pricingScheduled", {
                          provider: providerName(o.pricing.provider),
                        })}
                      </Chip>
                    ) : (
                      <Chip>{t("detail.pricingManual")}</Chip>
                    )
                  }
                />
              ) : null}
              {leads(`/properties/${d.property.id}/booking-engine`) ? (
                <StatusRow
                  href={`/properties/${d.property.id}/booking-engine`}
                  label={t("detail.bookingPage")}
                  testId="open-booking-engine"
                  chip={
                    o.vitals.directEnabled ? (
                      <Chip color="success">{t("states.live")}</Chip>
                    ) : (
                      <Chip>{t("detail.off")}</Chip>
                    )
                  }
                />
              ) : null}
            </ul>
          </Card>

          <Card title={t("channels")} data-testid="property-channels-card">
            <ul className="flex flex-col gap-2.5 text-sm">
              {channels.map((c) => (
                <li key={c.id} className="flex items-center justify-between gap-3">
                  {leads("/channels") ? (
                    <Link href={`/channels/${c.id}`} className="hover:underline">
                      <ChannelDot code={c.adapterCode} />
                    </Link>
                  ) : (
                    <ChannelDot code={c.adapterCode} />
                  )}
                  <Chip color={connectionTone(c.state)}>
                    {t(`detail.connection.${connectionKey(c.state)}`)}
                  </Chip>
                </li>
              ))}
              <li className="flex items-center justify-between gap-3">
                <ChannelDot code="direct" />
                {o.vitals.directEnabled ? (
                  <Chip color="success">{t("states.live")}</Chip>
                ) : !rights.may("channel:activate") ? (
                  <Chip>{t("detail.off")}</Chip>
                ) : (
                  <Link
                    href={`/properties/${d.property.id}/booking-engine`}
                    className="text-[13px] font-semibold text-accent hover:underline"
                  >
                    {t("detail.turnOn")}
                  </Link>
                )}
              </li>
              {(["AirBNB", "BookingCom"] as const)
                .filter((code) => !channels.some((c) => c.adapterCode === code))
                .filter(() => rights.may("channel:create"))
                .map((code) => (
                  <li key={code} className="flex items-center justify-between gap-3">
                    <ChannelDot code={code} />
                    <Link
                      href={
                        code === "AirBNB"
                          ? "/channels"
                          : `/channels/new?propertyId=${d.property.id}`
                      }
                      className="text-[13px] font-semibold text-accent hover:underline"
                    >
                      {t("detail.connect")}
                    </Link>
                  </li>
                ))}
            </ul>
          </Card>

          {o.shows.owner ? (
            <Card title={t("detail.owner")}>
              {o.extras.owner ? (
                <div className="text-sm">
                  <p className="font-semibold">{o.extras.owner.name}</p>
                  <p className="text-xs text-muted">
                    {ownerTerms(
                      o.extras.owner.model,
                      o.extras.owner.payout,
                      d.property.currency,
                      t,
                      locale,
                    )}
                  </p>
                  <Link
                    href={`/owners/${o.extras.owner.id}`}
                    className="mt-2 inline-block text-[13px] font-semibold text-accent hover:underline"
                  >
                    {t("detail.ownerSettings")}
                  </Link>
                </div>
              ) : (
                <div className="text-sm">
                  <p className="text-muted">{t("detail.noOwner")}</p>
                  <Link
                    href="/owners"
                    className="mt-2 inline-block text-[13px] font-semibold text-accent hover:underline"
                  >
                    {t("detail.addOwner")}
                  </Link>
                </div>
              )}
            </Card>
          ) : null}

          {o.shows.cleaning ? (
            <Card title={t("detail.team")}>
              {o.extras.cleaner ? (
                <p className="text-sm">
                  {t("detail.cleaning")} <strong>{o.extras.cleaner.name}</strong>
                  <span className="block text-xs text-muted">
                    {t("detail.turnoversAhead", { count: o.extras.upcomingTurnovers })}
                  </span>
                </p>
              ) : (
                <div className="text-sm">
                  <p className="text-muted">
                    {t("detail.noCleaner", { count: o.extras.upcomingTurnovers })}
                  </p>
                  <Link
                    href="/operations/crews"
                    className="mt-2 inline-block text-[13px] font-semibold text-accent hover:underline"
                  >
                    {t("detail.assignCrew")}
                  </Link>
                </div>
              )}
            </Card>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function StatusRow({
  href,
  label,
  chip,
  testId,
}: {
  href: string;
  label: string;
  chip: ReactNode;
  testId?: string;
}) {
  return (
    <li className="flex items-center justify-between gap-3">
      <Link
        href={href}
        className="font-semibold text-foreground hover:underline"
        data-testid={testId}
      >
        {label}
      </Link>
      {chip}
    </li>
  );
}

const PROVIDERS: Record<string, string> = {
  csv: "CSV",
  pricelabs: "PriceLabs",
  wheelhouse: "Wheelhouse",
  beyond: "Beyond",
};
const providerName = (p: string) => PROVIDERS[p] ?? p;
const CELL_STATES = ["pending", "in_flight", "synced", "failed", "conflicted"];

function connectionKey(state: string): string {
  return ["active", "mapped", "testing", "paused", "error", "draft"].includes(state)
    ? state
    : "draft";
}
function connectionTone(state: string): "success" | "info" | "warning" | "danger" | "default" {
  if (state === "active") return "success";
  if (state === "mapped" || state === "testing") return "info";
  if (state === "paused") return "warning";
  if (state === "error") return "danger";
  return "default";
}

function ownerTerms(
  model: Record<string, unknown>,
  payout: Record<string, unknown>,
  currency: string,
  t: T,
  locale: string,
): string {
  const kind = String(model.kind ?? "");
  const terms =
    kind === "commission_pct" && typeof model.rateBps === "number"
      ? t("detail.split", {
          owner: Math.round((10_000 - model.rateBps) / 100),
          us: Math.round(model.rateBps / 100),
        })
      : kind === "fixed_fee" && typeof model.amountMinor === "number"
        ? t("detail.fixedFee", { amount: money(model.amountMinor, currency, locale) })
        : kind === "guaranteed_rent" && typeof model.amountMinor === "number"
          ? t("detail.guaranteedRent", { amount: money(model.amountMinor, currency, locale) })
          : t("detail.tiered");
  const freq = payout.frequency === "fortnightly" ? "fortnightly" : "monthly";
  return `${terms} · ${t(`detail.statements.${freq}`)}`;
}

function PhotoMosaic({
  photos,
  t,
  more: importPage,
}: {
  photos: string[];
  t: T;
  /** Where more of them come from; null for whoever cannot import. */
  more: string | null;
}) {
  const tile = (i: number, cls: string, fallback: string) =>
    photos[i] ? (
      // eslint-disable-next-line @next/next/no-img-element -- remote OTA photo, no loader configured
      <img src={photos[i]} alt="" className={`h-full w-full rounded-xl object-cover ${cls}`} />
    ) : (
      <div className={`rounded-xl ${fallback} ${cls}`} aria-hidden="true" />
    );
  const more = Math.max(0, photos.length - 3);
  const words =
    photos.length === 0
      ? t("detail.noPhotos")
      : more > 0
        ? t("detail.morePhotos", { count: more })
        : t("detail.photosCount", { count: photos.length });
  const last =
    "col-span-2 flex items-center justify-center rounded-xl bg-success-soft px-3 text-center text-[13px] font-semibold text-success-soft-foreground";
  return (
    <div className="grid h-[220px] grid-cols-[2fr_1fr_1fr] grid-rows-2 gap-2">
      {tile(0, "row-span-2", "bg-accent-soft")}
      {tile(1, "", "bg-info-soft")}
      {tile(2, "", "bg-surface-secondary")}
      {importPage ? (
        <Link href={importPage} className={cn(last, "hover:underline")}>
          {words}
        </Link>
      ) : (
        <span className={last}>{words}</span>
      )}
    </div>
  );
}

/** "Checked just now", "Checked 12 min ago": when a channel last confirmed a night. */
function checkedAgo(iso: string, t: T, locale: string): string {
  const ms = new Date().getTime() - new Date(iso).getTime();
  return ms < 60_000
    ? t("detail.channexNow")
    : t("detail.channexAgo", { ago: elapsed(iso, new Date(), locale) });
}

function Kpis({
  o,
  currency,
  t,
  locale,
}: {
  o: PropertyOverview;
  currency: string;
  t: T;
  locale: string;
}) {
  const base = o.inventory.ratePlans.find((r) => !r.parentTitle && r.rateMinor !== null);
  const next = o.extras.nextArrival;
  const a = o.attention;
  const syncValue = a
    ? t("detail.syncCheck")
    : o.vitals.pendingCells > 0
      ? t("detail.syncSending")
      : t("detail.syncOk");
  const syncHint =
    a?.kind === "unmapped_bookings"
      ? t("chip.unmapped", { count: a.count })
      : a?.kind === "sync_failed"
        ? t("chip.syncFailed", { count: a.cells })
        : a?.kind === "setup_failed"
          ? t("chip.setupFailed")
          : a?.kind === "suspended"
            ? t("states.suspended")
            : o.vitals.pendingCells > 0
              ? t("detail.nightsWaiting", { count: o.vitals.pendingCells })
              : o.vitals.lastSyncedAt
                ? checkedAgo(o.vitals.lastSyncedAt, t, locale)
                : t("detail.inStep");
  return (
    <>
      <Stat
        label={t("occupancy30")}
        value={o.occupancyBps === null ? "—" : percent(o.occupancyBps / 10_000, { locale })}
        hint={t("detail.nightsBooked", {
          sold: o.vitals.nightsSold,
          available: o.vitals.nightsAvailable,
        })}
        testId="kpi-occupancy"
      />
      <Stat
        label={t("detail.adr30")}
        value={money(o.adrMinor, currency, locale)}
        hint={
          base
            ? t("detail.baseRate", { rate: money(base.rateMinor, base.currency, locale) })
            : undefined
        }
      />
      {o.shows.bookings ? (
        <Stat
          label={t("detail.nextArrival")}
          value={next ? day(next.date, locale).split(" ").slice(0, 2).join(" ") : "—"}
          hint={
            next ? (
              <Link href={`/reservations/${next.bookingId}`} className="hover:underline">
                {[next.guestName, channelName(channelLabel(next.channel, "direct"))]
                  .filter(Boolean)
                  .join(" · ")}
              </Link>
            ) : (
              t("detail.noArrivals")
            )
          }
        />
      ) : null}
      <Stat
        label={t("detail.sync")}
        value={<span className={a ? "text-warning" : "text-success"}>{syncValue}</span>}
        hint={syncHint}
      />
    </>
  );
}

function RoomsAndPlans({
  d,
  o,
  t,
  locale,
  can,
}: {
  d: Awaited<ReturnType<typeof loadProperty>>;
  o: PropertyOverview;
  t: T;
  locale: string;
  can: (action: unknown) => boolean;
}) {
  const single = d.property.kind === "single_unit";
  const rows = d.roomTypes.flatMap((rt) => {
    const plans = o.inventory.ratePlans.filter((p) => p.roomTypeId === rt.id);
    const units = d.units.filter((u) => u.roomTypeId === rt.id).length;
    const roomCell = (
      <>
        <strong>{single ? d.property.title : rt.title}</strong>
        <span className="block text-xs text-muted">
          {t("sleeps", { count: rt.maxOccupancy })}
          {!single ? ` · ${t("count.units", { count: units })}` : ""}
        </span>
      </>
    );
    const unitsCell =
      single || !can(updateRoomTypeCountAction) ? (
        rt.countOfRooms
      ) : (
        <form action={updateRoomTypeCountAction} className="flex items-center gap-1.5">
          <input type="hidden" name="propertyId" value={d.property.id} />
          <input type="hidden" name="roomTypeId" value={rt.id} />
          <Input
            name="countOfRooms"
            type="number"
            min={1}
            defaultValue={rt.countOfRooms}
            className="w-16"
            aria-label={t("wizard.rooms")}
          />
          <SubmitButton
            variant="ghost"
            size="sm"
            pendingLabel={t("saving")}
            aria-label={`${t("setCount")}: ${rt.title}`}
          >
            {t("setCount")}
          </SubmitButton>
        </form>
      );
    if (plans.length === 0)
      return [
        [
          roomCell,
          unitsCell,
          <span key="none" className="text-muted">
            {t("detail.noPlans")}
          </span>,
          null,
          null,
          null,
        ],
      ];
    return plans.map((rp, i) => [
      i === 0 ? roomCell : null,
      i === 0 ? unitsCell : null,
      <div key="plan">
        {rp.title}
        {rp.derivedOption ? (
          <span className="block text-xs text-muted">
            {derivedLabel(rp.derivedOption, rp.currency, t, locale)}
          </span>
        ) : null}
      </div>,
      money(rp.rateMinor, rp.currency, locale),
      rp.minStay ?? "—",
      rp.channels.length ? (
        <Dots key="channels" parts={rp.channels.map(channelName)} />
      ) : (
        <span key="channels" className="text-muted">
          —
        </span>
      ),
    ]);
  });
  return (
    <Card
      id="rooms"
      title={t("detail.roomsTitle")}
      className="scroll-mt-24"
      actions={
        can(addDerivedPlanAction) ? (
          <LinkButton href="#add-plan" variant="secondary" size="sm">
            <span aria-hidden="true">+</span>
            {t("detail.addRatePlan")}
          </LinkButton>
        ) : null
      }
    >
      <DataTable
        stack
        testId="rate-plans"
        columns={[
          t("cols.roomType"),
          t("cols.units"),
          t("cols.ratePlan"),
          { label: t("cols.rateTonight"), className: "tabular-nums" },
          { label: t("cols.minStay"), className: "tabular-nums" },
          t("cols.channels"),
        ]}
        rows={rows}
      />
      {can(addDerivedPlanAction) ? (
        <details id="add-plan" className="mt-4 rounded-xl border border-border p-4">
          <summary className="cursor-pointer text-sm font-medium">{t("derivedTitle")}</summary>
          <p className="mt-1 text-xs text-muted">{t("derivedHint")}</p>
          <form
            action={addDerivedPlanAction}
            className="mt-3 grid items-end gap-2 sm:grid-cols-5"
            data-testid="derived-form"
          >
            <input type="hidden" name="propertyId" value={d.property.id} />
            <Field label={t("derivedName")} name="title" placeholder={t("derivedPlaceholder")} />
            <Select label={t("parent")} name="parentRatePlanId">
              {d.ratePlans.map((rp) => (
                <option key={rp.id} value={rp.id}>
                  {rp.title}
                </option>
              ))}
            </Select>
            <Select label={t("direction")} name="direction">
              <option value="decrease">{t("decrease")}</option>
              <option value="increase">{t("increase")}</option>
            </Select>
            <Select label={t("by")} name="kind">
              <option value="percent">{t("percent")}</option>
              <option value="amount">{t("amount")}</option>
            </Select>
            <div className="flex gap-2">
              <Input
                name="value"
                type="number"
                min={0}
                step="0.01"
                defaultValue={10}
                aria-label={t("value")}
              />
              <SubmitButton pendingLabel={t("adding")}>{t("add")}</SubmitButton>
            </div>
          </form>
        </details>
      ) : null}
    </Card>
  );
}
