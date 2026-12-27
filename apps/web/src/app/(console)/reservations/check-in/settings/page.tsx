import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import { AUTOPILOT_LANGUAGES } from "@pms/core";
import { Card, EmptyState, LinkButton, PageHeader } from "@/components/ui";
import { guard } from "@/server/guard";
import { loadCheckInSetup } from "../check-in.actions";
import { OnAirbnb } from "./airbnb";
import { AutoMessages } from "./messages";
import { Numbers } from "./numbers";
import { SetupForm } from "./setup-form";

export async function generateMetadata() {
  const t = await getTranslations("checkInSetup");
  return { title: t("title") };
}

/**
 * What the online check-in asks (spec 10 §10.6a; persona: the owner-operator). The switches on
 * the left, what a guest is asked because of them on the right; then what the authorities call
 * each listing, the messages that ask by themselves, and what Airbnb allows.
 */
export default async function CheckInSettingsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { listing } = await searchParams;
  const [setup, t, desk, locale, messages] = await Promise.all([
    guard(() => loadCheckInSetup({ listing: listing ?? null })),
    getTranslations("checkInSetup"),
    getTranslations("checkInDesk"),
    getLocale(),
    getMessages(),
  ]);
  const header = (
    <PageHeader
      title={t("title")}
      description={t("lead")}
      tabs={false}
      crumb={[{ href: "/reservations/check-in", label: desk("title") }, { label: t("title") }]}
    />
  );
  if (setup.listings.length === 0)
    return (
      <div className="flex flex-col gap-5">
        {header}
        <Card>
          <EmptyState
            title={t("noListings")}
            description={t("noListingsHint")}
            action={
              <LinkButton href="/properties/new" variant="primary">
                {t("addListing")}
              </LinkButton>
            }
          />
        </Card>
      </div>
    );
  // names of languages and countries are made here: a browser may know other ones
  const language = new Intl.DisplayNames([locale], { type: "language" });
  const region = new Intl.DisplayNames([locale], { type: "region" });
  const languages = Object.fromEntries(
    [...new Set([...AUTOPILOT_LANGUAGES, ...Object.keys(setup.settings.rules.texts)])].map((l) => [
      l,
      language.of(l) ?? l,
    ]),
  );
  const countries = Object.fromEntries(
    setup.listings.flatMap((l) =>
      l.country ? [[l.country, region.of(l.country) ?? l.country]] : [],
    ),
  );
  return (
    <div className="flex flex-col gap-5" data-testid="check-in-setup">
      {header}
      {/* the root layout sends only a few namespaces to the client; these parts need their own */}
      <NextIntlClientProvider
        locale={locale}
        messages={{ checkInSetup: messages.checkInSetup, checkIn: messages.checkIn }}
      >
        <SetupForm
          key={setup.listing?.id ?? "all"}
          setup={{
            today: setup.today,
            listings: setup.listings,
            listing: setup.listing,
            settings: setup.settings,
            sample: setup.sample,
          }}
          languages={languages}
          countries={countries}
        />
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 lg:grid-cols-2">
          <Numbers
            listings={setup.listings.filter((l) => l.register)}
            open={setup.listing?.id ?? null}
          />
          <div className="flex min-w-0 flex-col gap-5">
            <AutoMessages messages={setup.messages} asks={asksAnything(setup.settings)} />
            {setup.onAirbnb ? (
              <OnAirbnb listings={setup.listings} settings={setup.settings} />
            ) : null}
          </div>
        </div>
      </NextIntlClientProvider>
    </div>
  );
}

const asksAnything = (s: {
  arrival: boolean;
  names: boolean;
  register: boolean;
  rules: { ask: boolean };
}): boolean => s.arrival || s.names || s.register || s.rules.ask;
