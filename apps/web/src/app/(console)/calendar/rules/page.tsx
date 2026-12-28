import { getLocale, getTranslations } from "next-intl/server";
import { RULE_TEMPLATES } from "@pms/core";
import Link from "@/components/link";
import {
  Card,
  ConfirmSubmit,
  LinkButton,
  PageHeader,
  SectionTitle,
  Select,
  Stat,
  SubmitButton,
  SwitchSubmit,
} from "@/components/ui";
import { money } from "@/lib/format";
import { guard } from "@/server/guard";
import { pricingOverview, type PricingListing, type PricingOverview } from "@/server/smart-pricing";
import { withPermission } from "@/server/with-permission";
import { ModeSwitch } from "./mode-switch";
import { Notice, RuleActionChips, Runs, TemplateGlyph } from "./parts";
import { deleteRuleAction, setHoldAction, toggleRuleAction } from "./rules.actions";
import { conditionWords, countWords, estimate, type Say } from "./words";

const load = withPermission<[], PricingOverview>(
  "yield_rule:read",
  { scope: "organization", audit: false },
  (ctx) => pricingOverview(ctx),
);

export async function generateMetadata() {
  const t = await getTranslations("priceRules");
  return { title: t("title") };
}

/** Listings shown before the rest folds away, so the page stays readable for a big portfolio. */
const SHOWN = 25;
/** How long a price typed by hand is left alone: a day, two days, a week, a month, for good. */
const HOLD_CHOICES = [24, 48, 168, 720];

/**
 * Price rules (spec 06 §6.5; revenue managers and hosts who price by hand today): which rules
 * there are, where they run, what they do right now, and the way back.
 */
export default async function PriceRulesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const [query, t, locale, view] = await Promise.all([
    searchParams,
    getTranslations("priceRules"),
    getLocale(),
    guard(() => load()),
  ]);
  const on = view.listings.filter((l) => l.mode !== "off");
  const templates = <Templates />;
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={t("title")}
        description={t("lead")}
        actions={
          <LinkButton href="/calendar/rules/new" variant="primary" data-testid="new-rule">
            {t("newRule")}
          </LinkButton>
        }
      />
      <Notice query={query} anyListingOn={on.length > 0} />
      {on.length > 0 ? <Stats view={view} locale={locale} /> : null}
      <Rules rules={view.rules} locale={locale} />
      {view.rules.length === 0 ? templates : null}
      <Listings listings={view.listings} locale={locale} />
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <Card
          title={t("runs.title")}
          {...(view.runs.length > 0 ? { description: t("runs.undoHint") } : {})}
        >
          <Runs runs={view.runs} />
        </Card>
        <Hold hours={view.holdHours} />
      </div>
      {view.rules.length === 0 ? null : templates}
    </div>
  );
}

async function Stats({ view, locale }: { view: PricingOverview; locale: string }) {
  const t = await getTranslations("priceRules.stat");
  const auto = view.listings.filter((l) => l.mode === "auto");
  const suggest = view.listings.filter((l) => l.mode === "suggest");
  const waiting = suggest.filter((l) => (l.summary?.nights ?? 0) > 0);
  const sum = (list: PricingListing[], of: (l: PricingListing) => number) =>
    list.reduce((n, l) => n + of(l), 0);
  const count = (n: number) => countWords(n, locale);
  // amounts of one currency only are added together
  const currencies = [...new Set(view.listings.filter((l) => l.nights > 0).map((l) => l.currency))];
  const against = currencies
    .map((c) => {
      const mine = view.listings.filter((l) => l.currency === c);
      return estimate(
        sum(mine, (l) => l.differenceMinor),
        c,
        locale,
      );
    })
    .join(" · ");
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Stat
        label={t("auto")}
        value={t("autoValue", { n: auto.length, total: view.listings.length })}
        hint={t("autoHint", { n: suggest.length })}
      />
      <Stat
        label={t("priced")}
        value={count(sum(view.listings, (l) => l.nights))}
        {...(against ? { hint: t("pricedHint", { amount: against }) } : {})}
        testId="stat-priced"
      />
      <Stat
        label={t("waiting")}
        value={count(sum(waiting, (l) => l.summary!.nights))}
        hint={t("waitingHint", { n: waiting.length })}
        testId="stat-waiting"
      />
      <Stat
        label={t("kept")}
        value={count(sum(view.listings, (l) => l.pinned))}
        hint={t("keptHint")}
      />
    </div>
  );
}

async function Rules({ rules, locale }: { rules: PricingOverview["rules"]; locale: string }) {
  const t = await getTranslations("priceRules");
  if (rules.length === 0)
    return (
      <Card title={t("rules.emptyTitle")}>
        <p className="max-w-prose text-sm text-muted">{t("rules.emptyBody")}</p>
      </Card>
    );
  return (
    <Card title={t("rules.title")} {...(rules.length > 1 ? { description: t("rules.lead") } : {})}>
      <ul className="flex flex-col divide-y divide-border">
        {rules.map((r) => {
          const when = conditionWords(r.condition, t as unknown as Say, locale);
          return (
            <li
              key={r.id}
              data-testid="rule-row"
              className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-3 py-4 first:pt-0 last:pb-0 sm:grid-cols-[auto_minmax(0,1fr)_auto_auto]"
            >
              <form action={toggleRuleAction} className="flex self-start sm:self-center">
                <input type="hidden" name="id" value={r.id} />
                <SwitchSubmit
                  on={r.enabled}
                  name="on"
                  label={t("rules.switch", { name: r.name })}
                  testId="rule-switch"
                />
              </form>
              <div className="min-w-0">
                <Link
                  href={`/calendar/rules/${r.id}`}
                  className="text-sm font-semibold hover:underline"
                >
                  {r.name}
                </Link>
                <p className="mt-0.5 text-[13px] text-muted">
                  {[
                    ...(when === r.name ? [] : [when]),
                    r.propertyIds ? t("listingCount", { n: r.propertyIds.length }) : t("rules.all"),
                    ...(r.enabled ? [t("rules.nights", { n: r.nights })] : [t("rules.off")]),
                  ].join(" · ")}
                </p>
              </div>
              <div className="col-start-2 sm:col-start-auto">
                <RuleActionChips rule={r} />
              </div>
              <div className="col-start-2 flex items-center gap-2 sm:col-start-auto">
                <LinkButton href={`/calendar/rules/${r.id}`} size="sm">
                  {t("rules.edit")}
                </LinkButton>
                <form action={deleteRuleAction}>
                  <input type="hidden" name="id" value={r.id} />
                  <ConfirmSubmit
                    title={t("rules.deleteTitle", { name: r.name })}
                    body={t("rules.deleteBody")}
                    confirmLabel={t("rules.deleteConfirm")}
                    cancelLabel={t("rules.keep")}
                    variant="danger"
                    testId="delete-rule"
                  >
                    {t("rules.delete")}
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

async function Templates() {
  const t = await getTranslations("priceRules.templates");
  return (
    <section className="flex flex-col gap-3">
      <div>
        <SectionTitle>{t("title")}</SectionTitle>
        <p className="mt-0.5 text-sm text-muted">{t("lead")}</p>
      </div>
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {RULE_TEMPLATES.map((key) => (
          <li key={key} className="flex">
            <Link
              href={`/calendar/rules/new?template=${key}`}
              aria-label={t("use", { name: t(`${key}.name`) })}
              data-testid={`template-${key}`}
              className="flex w-full flex-col gap-2 rounded-card border border-border bg-surface p-4 transition-colors hover:border-accent"
            >
              <TemplateGlyph template={key} />
              <span className="mt-1 text-sm font-semibold">{t(`${key}.name`)}</span>
              <span className="text-[13px] leading-snug text-muted">{t(`${key}.body`)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

async function Listings({ listings, locale }: { listings: PricingListing[]; locale: string }) {
  const t = await getTranslations("priceRules");
  if (listings.length === 0) return null;
  const modes = new Set(listings.map((l) => l.mode));
  const rows = (list: PricingListing[]) => (
    // one grid for all rows, so the columns line up
    <ul className="grid divide-y divide-border md:grid-cols-[minmax(0,1.2fr)_auto_minmax(0,1fr)_minmax(0,1.4fr)_auto] md:gap-x-5">
      {list.map((l) => (
        <ListingRow key={l.id} listing={l} locale={locale} />
      ))}
    </ul>
  );
  return (
    <Card
      title={t("listings.title")}
      description={t("listings.lead")}
      id="listings"
      className="scroll-mt-6"
    >
      {listings.length > 1 ? (
        <div className="-mx-5 mb-1 flex flex-wrap items-center gap-x-4 gap-y-2 border-y border-border bg-surface-secondary px-5 py-3">
          <span className="min-w-48 flex-1 text-sm font-semibold">
            {t("listings.all")} <span className="font-normal text-muted">· {listings.length}</span>
          </span>
          <ModeSwitch
            of={{ total: listings.length }}
            mode={modes.size === 1 ? listings[0]!.mode : null}
            name={t("listings.all")}
            priced={listings.reduce((n, l) => n + l.nights, 0)}
          />
        </div>
      ) : null}
      {rows(listings.slice(0, SHOWN))}
      {listings.length > SHOWN ? (
        <details className="border-t border-border">
          <summary className="cursor-pointer py-3 text-sm font-semibold text-accent">
            {t("listing.more", { n: listings.length })}
          </summary>
          {rows(listings.slice(SHOWN))}
        </details>
      ) : null}
    </Card>
  );
}

async function ListingRow({ listing: l, locale }: { listing: PricingListing; locale: string }) {
  const t = await getTranslations("priceRules.listings");
  const href = `/calendar/rules/listing/${l.id}`;
  const review = l.mode === "suggest" && (l.summary?.nights ?? 0) > 0;
  return (
    <li
      data-testid="listing-row"
      className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2.5 py-3.5 last:pb-0 md:col-span-full md:grid-cols-subgrid"
    >
      <Link href={href} className="truncate-name text-sm font-semibold hover:underline">
        {l.title}
      </Link>
      <div className="order-3 col-span-2 md:order-none md:col-span-1">
        <ModeSwitch of={{ propertyId: l.id }} mode={l.mode} name={l.title} priced={l.nights} />
      </div>
      <p className="order-5 col-span-2 text-[13px] text-muted tabular-nums empty:hidden md:order-none md:col-span-1 md:empty:block">
        <Limits listing={l} locale={locale} />
      </p>
      <p className="order-4 col-span-2 text-[13px] text-muted tabular-nums empty:hidden md:order-none md:col-span-1 md:empty:block">
        <RightNow listing={l} locale={locale} />
      </p>
      <LinkButton
        href={href}
        size="sm"
        variant={review ? "primary" : "secondary"}
        className="order-2 justify-self-end md:order-none"
      >
        {t(review ? "review" : l.mode === "auto" ? "see" : "preview")}
      </LinkButton>
    </li>
  );
}

async function Limits({ listing: l, locale }: { listing: PricingListing; locale: string }) {
  const t = await getTranslations("priceRules.listings");
  const lows = l.limits.flatMap((x) => (x.floorMinor === null ? [] : [x.floorMinor]));
  const highs = l.limits.flatMap((x) => (x.ceilingMinor === null ? [] : [x.ceilingMinor]));
  const amount = (minor: number) => money(minor, l.currency, locale);
  const from = lows.length > 0 ? amount(Math.min(...lows)) : null;
  const to = highs.length > 0 ? amount(Math.max(...highs)) : null;
  if (from && to) return t("between", { from, to });
  if (from) return t("from", { from });
  if (to) return t("upTo", { to });
  return (
    <>
      {t("noLimits")} ·{" "}
      <Link
        href={`/calendar/rules/listing/${l.id}#limits`}
        className="font-semibold text-accent hover:underline"
      >
        {t("setLimits")}
      </Link>
    </>
  );
}

/** What the rules do on a listing now, in one line. */
async function RightNow({ listing: l, locale }: { listing: PricingListing; locale: string }) {
  const t = await getTranslations("priceRules.listings");
  if (l.lastError) return <span className="text-danger">{t("failed")}</span>;
  if (l.mode === "off") return null;
  if (!l.lastRunAt) return t("soon");
  const ifSold = (minor: number) => t("ifSold", { amount: estimate(minor, l.currency, locale) });
  if (l.mode === "suggest") {
    if (!l.summary || l.summary.nights === 0) return t("nothing");
    return [t("toReview", { n: l.summary.nights }), ifSold(l.summary.upliftMinor)].join(" · ");
  }
  const stopped = Object.values(l.summary?.stopped ?? {}).reduce((a, b) => a + b, 0);
  return [
    t("priced", { n: l.nights }),
    ...(l.nights > 0 ? [ifSold(l.differenceMinor)] : []),
    ...(stopped > 0 ? [t("stopped", { n: stopped })] : []),
  ].join(" · ");
}

async function Hold({ hours }: { hours: number | null }) {
  const t = await getTranslations("priceRules.hold");
  const choices =
    hours === null || HOLD_CHOICES.includes(hours)
      ? HOLD_CHOICES
      : [hours, ...HOLD_CHOICES].sort((a, b) => a - b);
  return (
    <Card title={t("title")}>
      <form action={setHoldAction} className="flex flex-wrap items-end gap-3">
        <Select
          name="hours"
          label={t("label")}
          description={t("hint")}
          defaultValue={hours === null ? "" : String(hours)}
          options={[
            ...choices.map((h) => ({
              value: String(h),
              label: t("days", { n: Math.round(h / 24) }),
            })),
            { value: "", label: t("forGood") },
          ]}
        />
        <SubmitButton variant="secondary" testId="save-hold">
          {t("save")}
        </SubmitButton>
      </form>
    </Card>
  );
}
