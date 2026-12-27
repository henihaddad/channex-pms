import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/ui";
import { guard } from "@/server/guard";
import { loadCombinedListings } from "../combined.actions";
import { CombinedForm } from "../combined-form";

export async function generateMetadata() {
  const t = await getTranslations("combined");
  return { title: t("newTitle") };
}

/** Combining listings: what belongs together, and what that does to the calendar, before it does. */
export default async function NewCombinedListingPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const sp = await searchParams;
  const [view, t, locale, messages] = await Promise.all([
    guard(() => loadCombinedListings()),
    getTranslations("combined"),
    getLocale(),
    getMessages(),
  ]);
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("newTitle")}
        description={t("lead")}
        tabs={false}
        crumb={[{ href: "/properties/combined", label: t("title") }, { label: t("crumb.new") }]}
      />
      <NextIntlClientProvider locale={locale} messages={{ combined: messages.combined }}>
        <CombinedForm view={view} saved={null} wholeId={sp.whole ?? null} />
      </NextIntlClientProvider>
    </div>
  );
}
