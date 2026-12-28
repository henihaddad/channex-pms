import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/ui";
import { guard } from "@/server/guard";
import { QuoteEditor } from "../editor";
import { loadQuoteForm } from "../quotes.actions";

export async function generateMetadata() {
  const t = await getTranslations("quotes");
  return { title: t("new") };
}

/**
 * A quote for one guest (spec 10 §10.5b; personas: the reservations agent, the owner-operator).
 * Where, when and who may come in the address; an email address or a telephone number never does.
 */
export default async function NewQuotePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const sp = await searchParams;
  const [t, form] = await Promise.all([
    getTranslations("quotes"),
    guard(() => loadQuoteForm({ id: null })),
  ]);
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("new")}
        description={t("newLead")}
        tabs={false}
        crumb={[
          { href: "/reservations", label: t("reservations") },
          { href: "/reservations/quotes", label: t("title") },
          { label: t("newCrumb") },
        ]}
      />
      <QuoteEditor form={form} query={sp} back="/reservations/quotes" />
    </div>
  );
}
