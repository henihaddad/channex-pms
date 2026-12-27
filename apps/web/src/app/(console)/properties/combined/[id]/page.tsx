import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { ConfirmSubmit, PageHeader } from "@/components/ui";
import { guard } from "@/server/guard";
import { loadCombinedListings, takeApartAction } from "../combined.actions";
import { CombinedForm } from "../combined-form";

export async function generateMetadata() {
  const t = await getTranslations("combined");
  return { title: t("title") };
}

/** One house: change what it is made of, or sell every part on its own again. */
export default async function CombinedListingPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [view, t, locale, messages] = await Promise.all([
    guard(() => loadCombinedListings()),
    getTranslations("combined"),
    getLocale(),
    getMessages(),
  ]);
  const house = view.combined.find((c) => c.whole.id === id);
  if (!house) notFound();
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={house.whole.title}
        tabs={false}
        crumb={[{ href: "/properties/combined", label: t("title") }, { label: t("crumb.change") }]}
        actions={
          <form action={takeApartAction}>
            <input type="hidden" name="wholeId" value={house.whole.id} />
            <ConfirmSubmit
              title={t("apart.ask", { title: house.whole.title })}
              body={t("apart.body")}
              confirmLabel={t("apart.yes")}
              cancelLabel={t("apart.no")}
              pendingLabel={t("apart.doing")}
              testId="take-apart"
            >
              {t("apart.button")}
            </ConfirmSubmit>
          </form>
        }
      />
      <NextIntlClientProvider locale={locale} messages={{ combined: messages.combined }}>
        <CombinedForm view={view} saved={house} wholeId={house.whole.id} />
      </NextIntlClientProvider>
    </div>
  );
}
