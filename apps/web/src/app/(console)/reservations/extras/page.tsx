import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import { byCharacter, channelTitle } from "@pms/core";
import { Requests } from "@/components/stay-extras-requests";
import { wishText, type SayExtras } from "@/components/stay-extras-text";
import Link from "@/components/link";
import { Alert, Card, Chip, EmptyState, LinkButton, PageHeader, Stat } from "@/components/ui";
import { day, money } from "@/lib/format";
import { guard } from "@/server/guard";
import { EXTRAS_LOOK_BACK_DAYS, EXTRAS_SOLD_DAYS, type ExtrasPage } from "@/server/stay-extras";
import { loadExtras } from "./extras.actions";
import { Messages } from "./messages";
import { OffersForm } from "./offers-form";

export async function generateMetadata() {
  const t = await getTranslations("stayExtras");
  return { title: t("page.title") };
}

/**
 * What guests can add to a stay (spec 10 §10.5a; personas: the owner-operator, guest
 * relations): what waits for an answer comes first, then the three offers with what they would
 * mean for the next real stays, then what was sold.
 */
export default async function StayExtrasPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const sp = await searchParams;
  const [view, t, locale, messages] = await Promise.all([
    guard(() => loadExtras({ listing: sp.listing ?? null })),
    getTranslations("stayExtras"),
    getLocale(),
    getMessages(),
  ]);
  if (view.listings.length === 0)
    return (
      <div className="space-y-5">
        <PageHeader title={t("page.title")} description={t("page.lead")} />
        <Card>
          <EmptyState
            title={t("page.noListings")}
            description={t("page.noListingsHint")}
            action={
              <LinkButton href="/properties/new" variant="primary">
                {t("page.addListing")}
              </LinkButton>
            }
          />
        </Card>
      </div>
    );
  return (
    <div className="space-y-5" data-testid="extras-page">
      <PageHeader title={t("page.title")} description={t("page.lead")} />
      {/* the root layout sends only a few namespaces to the client; these parts need their own */}
      <NextIntlClientProvider locale={locale} messages={{ stayExtras: messages.stayExtras }}>
        {view.requests.length > 0 ? (
          <Card
            title={t("requests.title")}
            description={t("requests.sub")}
            data-testid="extra-requests"
          >
            <Requests requests={view.requests} />
          </Card>
        ) : null}
        <ToChange rows={view.toChange} />
        <OffersForm
          key={view.listing?.id ?? "all"}
          view={{
            listings: view.listings,
            listing: view.listing,
            settings: view.settings,
            preview: view.preview,
            back: view.back,
          }}
          backDays={EXTRAS_LOOK_BACK_DAYS}
        />
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-2">
          <Messages messages={view.messages} />
          <OwnExtras listings={view.listings} />
        </div>
        <Sold view={view} />
      </NextIntlClientProvider>
    </div>
  );
}

/** Said yes here, but the channel does not know yet: the one thing nobody else will do. */
async function ToChange({ rows }: { rows: ExtrasPage["toChange"] }) {
  const [t, locale] = await Promise.all([getTranslations("stayExtras"), getLocale()]);
  if (rows.length === 0) return null;
  return (
    <Alert tone="warning" live={false} title={t("toChange.title")} data-testid="extras-to-change">
      <ul className="flex flex-col gap-1">
        {rows.map((r) => {
          const nights = Object.keys(r.nightly ?? {}).sort(byCharacter);
          return (
            <li key={r.id}>
              <Link href={`/reservations/${r.bookingId}`} className="font-semibold underline">
                <bdi>{r.guestName}</bdi>
              </Link>{" "}
              · <bdi>{r.propertyTitle}</bdi> ·{" "}
              {t("toChange.line", {
                nights: r.quantity,
                days: nights.map((d) => day(d, locale)).join(", "),
                channel: channelTitle(r.channel),
              })}
            </li>
          );
        })}
      </ul>
    </Alert>
  );
}

const TONE = {
  confirmed: "success",
  declined: "default",
  withdrawn: "default",
  cancelled: "warning",
  lapsed: "warning",
  requested: "accent",
} as const;

async function Sold({ view }: { view: ExtrasPage }) {
  const [t, locale] = await Promise.all([getTranslations("stayExtras"), getLocale()]);
  const say = t as unknown as SayExtras;
  const byCurrency = new Map<string, { count: number; minor: number }>();
  for (const s of view.sold) {
    const c = byCurrency.get(s.currency) ?? { count: 0, minor: 0 };
    byCurrency.set(s.currency, { count: c.count + s.count, minor: c.minor + s.minor });
  }
  return (
    <Card title={t("sold.title", { days: EXTRAS_SOLD_DAYS })}>
      {view.recent.length === 0 ? (
        <p className="text-sm text-muted">{t("sold.none")}</p>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[...byCurrency].map(([currency, s]) => (
              <Stat
                key={currency}
                label={t("sold.agreed", { n: s.count })}
                value={money(s.minor, currency, locale)}
                testId="extras-sold"
              />
            ))}
          </div>
          <ul className="mt-4 divide-y divide-border" data-testid="extras-recent">
            {view.recent.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5 text-sm">
                <span className="min-w-0 flex-1 basis-64">
                  <Link
                    href={`/reservations/${r.bookingId}`}
                    className="font-semibold hover:underline"
                  >
                    <bdi>{r.guestName}</bdi>
                  </Link>{" "}
                  <span className="text-muted">
                    · <bdi>{r.propertyTitle}</bdi> · <bdi>{wishText(r, say, locale)}</bdi>
                  </span>
                </span>
                <span className="tabular-nums">
                  {r.amountMinor === 0 ? t("guest.free") : money(r.amountMinor, r.currency, locale)}
                </span>
                <Chip size="sm" color={TONE[r.state]}>
                  {t(`states.${r.state}`)}
                </Chip>
              </li>
            ))}
          </ul>
        </>
      )}
    </Card>
  );
}

/** Breakfast, a transfer, a cot: sold on each listing's booking page and on the guest page. */
async function OwnExtras({ listings }: { listings: ExtrasPage["listings"] }) {
  const t = await getTranslations("stayExtras");
  const sorted = [...listings].sort((a, b) => b.extras - a.extras);
  const list = (some: typeof sorted) => (
    <ul className="divide-y divide-border text-sm">
      {some.map((l) => (
        <li key={l.id} className="flex items-center justify-between gap-3 py-2 first:pt-0">
          <bdi className="min-w-0 truncate">{l.title}</bdi>
          <Link
            href={`/properties/${l.id}/booking-engine#extras`}
            className="shrink-0 font-semibold text-accent hover:underline"
          >
            {l.extras === 0 ? t("own.add") : t("own.count", { n: l.extras })}
          </Link>
        </li>
      ))}
    </ul>
  );
  const rest = sorted.slice(6);
  return (
    <Card title={t("own.title")} description={t("own.sub")}>
      {list(sorted.slice(0, 6))}
      {rest.length > 0 ? (
        <details className="mt-1 border-t border-border pt-2 text-sm">
          <summary className="w-fit cursor-pointer py-1 font-semibold text-muted hover:text-foreground">
            {t("own.more", { n: rest.length })}
          </summary>
          {list(rest)}
        </details>
      ) : null}
    </Card>
  );
}
