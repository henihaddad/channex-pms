import { getTranslations } from "next-intl/server";
import { browserLocale } from "@/i18n/request";

/**
 * For whoever is signed in to the console and opened somebody's link to see what they see: in their
 * own language, on a page in the other's.
 */
export async function Visiting({ name }: { name: string }) {
  const locale = await browserLocale();
  const t = await getTranslations({ locale, namespace: "cleaner" });
  return (
    <aside
      lang={locale}
      dir={locale === "ar" ? "rtl" : "ltr"}
      className="bg-warning-soft px-3 py-2 text-center text-xs text-warning-soft-foreground"
      data-testid="visiting"
    >
      {t.rich("visiting", { who: () => <bdi className="font-semibold">{name}</bdi> })}
    </aside>
  );
}
