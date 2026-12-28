import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import { Card, EmptyState, LinkButton, PageHeader } from "@/components/ui";
import { guard } from "@/server/guard";
import { loadLinkForm } from "../calendars.actions";
import { LinkForm } from "./link-form";

type Search = { searchParams: Promise<Record<string, string | undefined>> };

export async function generateMetadata() {
  const t = await getTranslations("calendarLinks");
  return { title: t("form.title") };
}

/**
 * A new calendar link, or a new address for one (spec 06 §6.7a): what is in the calendar and
 * what it would do here is shown before anything is saved.
 */
export default async function LinkCalendarPage({ searchParams }: Search) {
  const sp = await searchParams;
  const [{ listings, page }, t, locale, messages] = await Promise.all([
    guard(() => loadLinkForm(sp.link ?? null)),
    getTranslations("calendarLinks"),
    getLocale(),
    getMessages(),
  ]);
  const link = page?.link ?? null;
  const title = link ? t("form.moveTitle", { site: link.name }) : t("form.title");
  return (
    <div className="flex max-w-3xl flex-col gap-5">
      <PageHeader
        tabs={false}
        crumb={[
          { href: "/channels/calendars", label: t("title") },
          ...(link
            ? [{ href: `/channels/calendars/${link.id}`, label: `${link.name} · ${link.listing}` }]
            : []),
          { label: title },
        ]}
        title={title}
        description={t("form.lead")}
      />
      {listings.length === 0 ? (
        <Card>
          <EmptyState
            title={t("form.noListings")}
            description={t("form.noListingsHint")}
            action={
              <LinkButton href="/properties/new" variant="primary">
                {t("form.addListing")}
              </LinkButton>
            }
          />
        </Card>
      ) : (
        <NextIntlClientProvider
          locale={locale}
          messages={{ calendarLinks: messages.calendarLinks }}
        >
          <LinkForm listings={listings} link={link} listing={sp.listing ?? null} />
        </NextIntlClientProvider>
      )}
    </div>
  );
}
