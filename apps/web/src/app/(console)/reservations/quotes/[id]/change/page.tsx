import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/ui";
import { guard } from "@/server/guard";
import { QuoteEditor } from "../../editor";
import { loadQuoteForm } from "../../quotes.actions";

export async function generateMetadata() {
  const t = await getTranslations("quotes");
  return { title: t("change") };
}

/** Other terms under the address the guest already has (spec 10 §10.5b). */
export default async function ChangeQuotePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [t, form] = await Promise.all([
    getTranslations("quotes"),
    guard(() => loadQuoteForm({ id })),
  ]);
  const page = `/reservations/quotes/${id}`;
  // answered, or being paid: there is nothing to change any more, and its page says why
  if (form.quote?.state === "accepted") redirect(page);
  if (form.quote?.hold?.paying) redirect(`${page}?problem=paying`);
  const guest = form.quote?.guest?.name ?? "";
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={t("change")}
        description={t("changeLead")}
        tabs={false}
        crumb={[
          { href: "/reservations", label: t("reservations") },
          { href: "/reservations/quotes", label: t("title") },
          { href: page, label: guest || t("one") },
          { label: t("changeCrumb") },
        ]}
      />
      <QuoteEditor form={form} back={page} />
    </div>
  );
}
